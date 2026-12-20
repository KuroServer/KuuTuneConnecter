// SPDX-License-Identifier: Apache-2.0
import { parseSensorState } from "./home-assistant.mjs";
const REGISTRY_URL = "ws://supervisor/core/websocket";
const QUERIES = ["config/device_registry/list", "config/entity_registry/list", "get_states"];
const PLATFORMS = new Map([["matter", "matter"], ["switchbot", "bluetooth"]]);
const CAPABILITIES = new Map([
    ["switch", "power"], ["fan", "power"], ["humidifier", "power"], ["climate", "climate"],
]);

export async function discoverDevices(token, approvedDevices = [], openSocket = url => new WebSocket(url)) {
    if (typeof token !== "string" || !token) throw new TypeError("A Supervisor token is required");
    const socket = openSocket(REGISTRY_URL);
    try {
        const results = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => fail(), 8_000);
            const replies = new Map();
            let stage = "challenge";
            const fail = () => {
                clearTimeout(timeout);
                reject(new Error("Home Assistant device discovery failed"));
            };
            socket.addEventListener("error", fail, { once: true });
            socket.addEventListener("close", fail, { once: true });
            socket.addEventListener("message", ({ data }) => {
                try {
                    const message = JSON.parse(data);
                    if (stage === "challenge" && message.type === "auth_required") {
                        stage = "auth";
                        socket.send(JSON.stringify({ type: "auth", access_token: token }));
                    } else if (stage === "auth" && message.type === "auth_ok") {
                        stage = "queries";
                        QUERIES.forEach((type, index) => socket.send(JSON.stringify({ id: index + 1, type })));
                    } else if (stage === "auth" && message.type === "auth_invalid") {
                        fail();
                    } else if (stage === "queries" && message.type === "result" &&
                        Number.isInteger(message.id) && message.id >= 1 && message.id <= QUERIES.length) {
                        if (message.success !== true || !Array.isArray(message.result)) return fail();
                        replies.set(message.id, message.result);
                        if (replies.size === QUERIES.length) {
                            clearTimeout(timeout);
                            resolve(QUERIES.map((_, index) => replies.get(index + 1)));
                        }
                    }
                } catch {
                    fail();
                }
            });
        });
        return groupDevices(...results, approvedDevices);
    } finally {
        socket.close();
    }
}

export function groupDevices(devices, entities, states, approvedDevices = []) {
    const devicesById = new Map(devices.filter(device => !device.disabled_by).map(device => [device.id, device]));
    const statesByEntity = new Map(states.map(state => [state.entity_id, state]));
    const groups = new Map();
    const identities = new Map();

    for (const entity of [...entities].sort((left, right) => String(left.device_id).localeCompare(String(right.device_id)))) {
        if (entity.disabled_by || entity.hidden_by || entity.entity_category) continue;

        const state = statesByEntity.get(entity.entity_id);
        const device = devicesById.get(entity.device_id);
        if (!state || !device || typeof entity.id !== "string") continue;
        const transport = PLATFORMS.get(entity.platform) ??
            (device.connections?.some(([kind]) => kind === "bluetooth") ? "bluetooth" : null);
        if (!transport) continue;

        const domain = entity.entity_id.split(".")[0];
        const deviceClass = state.attributes?.device_class;
        const sensor = domain === "sensor" && ["temperature", "humidity"].includes(deviceClass);
        const capability = sensor ? deviceClass : CAPABILITIES.get(domain);
        if (!capability) continue;

        // A Matter child entry explicitly identifies its physical parent. via_device_id
        // represents a bridge relationship and never establishes physical identity.
        const parent = sensor && transport === "matter" ? devicesById.get(device.parent_device_id) : undefined;
        const physical = parent ?? device;
        const identity = physicalIdentity(physical);
        const key = identity ? identities.get(identity) ?? physical.id : physical.id;
        if (identity) identities.set(identity, key);

        const names = [physical.name_by_user, entity.name, physical.name, entity.original_name,
            state.attributes?.friendly_name, entity.entity_id];
        const nameRank = names.findIndex(name => typeof name === "string" && name.trim());
        let group = groups.get(key);
        if (!group) {
            group = { id: key, name: names[nameRank].trim(), nameRank, endpoints: [] };
            groups.set(key, group);
        } else if (nameRank < group.nameRank) {
            group.name = names[nameRank].trim();
            group.nameRank = nameRank;
        }
        group.endpoints.push({
            id: entity.id,
            entityId: entity.entity_id,
            transport,
            ...(transport === "matter" ? { matterId: entity.unique_id } : {}),
            capability,
            available: state.state !== "unavailable" && state.state !== "unknown",
            ...(sensor ? { reading: parseSensorState(state, deviceClass) } : {}),
            ...(capability === "power" && ["on", "off"].includes(state.state) ? { powerOn: state.state === "on" } : {}),
        });
    }

    groupApprovedSensors(groups, approvedDevices);
    for (const { temperature, humidity, cloud_id } of approvedDevices) {
        if (typeof cloud_id !== "string" || !/^[0-9a-f]{12}$/i.test(cloud_id)) continue;
        const group = [...groups.values()].find(group => group.endpoints.some(endpoint =>
            endpoint.entityId === (temperature || humidity)));
        if (group) group.cloudId = cloud_id.toUpperCase();
    }
    return [...groups.values()].sort((left, right) => left.name.localeCompare(right.name))
        .map(({ nameRank, ...group }) => group);
}

function groupApprovedSensors(groups, approvedDevices) {
    for (const { temperature, humidity } of approvedDevices) {
        if (!temperature || !humidity) continue;
        const temperatureGroup = [...groups.values()].find(group =>
            group.endpoints.some(endpoint => endpoint.entityId === temperature && endpoint.capability === "temperature"));
        const humidityGroup = [...groups.values()].find(group =>
            group.endpoints.some(endpoint => endpoint.entityId === humidity && endpoint.capability === "humidity"));
        if (!temperatureGroup || !humidityGroup || temperatureGroup === humidityGroup) continue;
        // Only move the approved endpoint. Other endpoints on either HA
        // device have not been identified as part of the same measurement.
        const endpoint = humidityGroup.endpoints.find(candidate => candidate.entityId === humidity);
        temperatureGroup.endpoints.push(endpoint);
        if (humidityGroup.nameRank < temperatureGroup.nameRank) {
            temperatureGroup.name = humidityGroup.name;
            temperatureGroup.nameRank = humidityGroup.nameRank;
        }
        humidityGroup.endpoints = humidityGroup.endpoints.filter(candidate => candidate !== endpoint);
        if (humidityGroup.endpoints.length === 0) groups.delete(humidityGroup.id);
    }
}

function physicalIdentity(device) {
    if (device.parent_device_id) return null;
    const connections = (device.connections ?? [])
        .filter(([kind, address]) => ["mac", "bluetooth"].includes(kind) &&
            /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(address))
        .map(([kind, address]) => [kind, address.toLowerCase()])
        .filter(([, address]) => !["00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff"].includes(address))
        .map(([kind, address]) => `${kind}:${address}`);
    const unique = [...new Set(connections)];
    return unique.length === 1 ? unique[0] : null;
}
