// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createInventoryPublisher, createPowerReceiver } from "./cloud-inventory.mjs";
import { matterServerAddress } from "./matter-direct.mjs";

const measurement = /^(\d{1,5})\/(1026|1029|6)\/0$/;
const identity = key => createHash("sha256").update(key).digest("hex").slice(0, 32);
const parse = (data) => JSON.parse(data, (key, value, context) =>
    ["node_id", "compressed_fabric_id"].includes(key) && /^\d+$/.test(context?.source ?? "")
        ? context.source : value);

export async function discoverMatter(address, openSocket = url => new WebSocket(url), now = Date.now) {
    const socket = openSocket(matterServerAddress(address, { standalone: true }));
    try {
        return await new Promise((resolve, reject) => {
            let fabric;
            const devices = new Map();
            const pending = new Map();
            const fail = () => {
                clearTimeout(timeout);
                reject(new Error("Matter Server inventory could not be read"));
            };
            const finish = () => {
                clearTimeout(timeout);
                resolve([...devices.values()]);
            };
            const timeout = setTimeout(fail, 20_000);
            socket.addEventListener("error", fail, { once: true });
            socket.addEventListener("close", fail, { once: true });
            socket.addEventListener("message", ({ data }) => {
                try {
                    const message = parse(data);
                    if (!fabric && /^\d+$/.test(message.compressed_fabric_id ?? "")) {
                        fabric = message.compressed_fabric_id;
                        socket.send(JSON.stringify({ message_id: "nodes", command: "get_nodes" }));
                    } else if (message.message_id === "nodes") {
                        if (!Array.isArray(message.result)) return fail();
                        const requests = [];
                        for (const node of message.result) {
                            if (!/^\d+$/.test(node.node_id ?? "") || !node.attributes) continue;
                            const paths = new Map();
                            for (const path of Object.keys(node.attributes)) {
                                const match = measurement.exec(path);
                                if (!match || Number(match[1]) > 65535) continue;
                                const endpoint = match[1];
                                // Aggregators expose their bridged devices as separate endpoints.
                                const bridge = Object.hasOwn(node.attributes, endpoint + "/57/17");
                                const deviceId = identity(`matter-device:${fabric}:${node.node_id}:${bridge ? endpoint : "node"}`);
                                const labels = [node.attributes[endpoint + "/57/5"], node.attributes["0/40/5"],
                                    node.attributes[endpoint + "/57/3"], node.attributes["0/40/3"]];
                                const name = labels.find(label => typeof label === "string" && label.trim());
                                const device = devices.get(deviceId) ?? {
                                    id: deviceId,
                                    name: name?.trim() || `Matter ${node.node_id}${bridge ? " / " + endpoint : ""}`,
                                    endpoints: [],
                                };
                                devices.set(deviceId, device);
                                const sensor = {
                                    id: identity(`matter-${match[2] === "6" ? "power" : "sensor"}:${fabric}:${node.node_id}:${path}`),
                                    capability: match[2] === "6" ? "power" : match[2] === "1026" ? "temperature" : "humidity",
                                    transport: "matter-direct",
                                    available: false,
                                    ...(match[2] === "6" ? { matter: { fabric, nodeId: node.node_id, endpoint: Number(endpoint) } } : {}),
                                };
                                device.endpoints.push(sensor);
                                paths.set(path, sensor);
                            }
                            if (!paths.size || node.available === false) continue;
                            const id = "read:" + node.node_id;
                            pending.set(id, paths);
                            requests.push({ message_id: id, command: "read_attribute",
                                args: { node_id: JSON.rawJSON(String(node.node_id)), attribute_path: [...paths.keys()] } });
                        }
                        for (const request of requests) socket.send(JSON.stringify(request));
                        if (!pending.size) finish();
                    } else if (pending.has(message.message_id)) {
                        const paths = pending.get(message.message_id);
                        pending.delete(message.message_id);
                        for (const [path, sensor] of paths) {
                            const value = message.result?.[path];
                            if (sensor.capability === "power") {
                                if (typeof value === "boolean") {
                                    sensor.available = true;
                                    sensor.powerOn = value;
                                }
                                continue;
                            }
                            const minimum = sensor.capability === "temperature" ? -10000 : 0;
                            const maximum = sensor.capability === "temperature" ? 15000 : 10000;
                            if (!Number.isInteger(value) || value < minimum || value > maximum) continue;
                            sensor.available = true;
                            sensor.reading = { value: value / 100, timestamp: new Date(now()).toISOString(), fresh: true };
                        }
                        if (!pending.size) finish();
                    }
                } catch { fail(); }
            });
        });
    } finally {
        socket.close();
    }
}

export async function sendMatterPower(address, target, on, expiresAt,
    openSocket = url => new WebSocket(url), now = Date.now) {
    if (typeof on !== "boolean" || !Number.isFinite(expiresAt) || expiresAt <= now()) return false;
    const socket = openSocket(matterServerAddress(address, { standalone: true }));
    try {
        return await new Promise(resolve => {
            let sent = false;
            const finish = result => { clearTimeout(timer); resolve(result); };
            const timer = setTimeout(() => finish(false), Math.min(4000, expiresAt - now()));
            socket.addEventListener("error", () => finish(false), { once: true });
            socket.addEventListener("close", () => finish(false), { once: true });
            socket.addEventListener("message", ({ data }) => {
                try {
                    const message = parse(data);
                    if (!sent && message.compressed_fabric_id) {
                        if (message.compressed_fabric_id !== target.fabric || now() >= expiresAt) return finish(false);
                        sent = true;
                        socket.send(JSON.stringify({ message_id: "power", command: "device_command", args: {
                            node_id: JSON.rawJSON(String(target.nodeId)), endpoint_id: target.endpoint, cluster_id: 6,
                            command_name: on ? "on" : "off", payload: {},
                        } }));
                    } else if (sent && message.message_id === "power") {
                        finish(Object.hasOwn(message, "result") && !Object.hasOwn(message, "error_code"));
                    }
                } catch { finish(false); }
            });
        });
    } finally { socket.close(); }
}

async function run(configPath) {
    const { matter_server, cloud, power_endpoints = [] } = JSON.parse(await readFile(configPath, "utf8"));
    const address = matterServerAddress(matter_server, { standalone: true });
    if (!Array.isArray(power_endpoints) || power_endpoints.some(id => typeof id !== "string" || !/^[0-9a-f]{32}$/i.test(id)))
        throw new TypeError("Invalid Matter power endpoint allowlist");
    const approved = new Set(cloud?.receive_power ? power_endpoints.map(id => id.toLowerCase()) : []);
    const allowed = new Set();
    const announced = new Set();
    const publish = createInventoryPublisher(cloud, fetch, allowed);
    if (!publish) throw new TypeError("A KuuTune connector registration is required");
    let targets = new Map();
    const receive = approved.size ? createPowerReceiver(cloud, (id, power, climate, fan, expiresAt) => {
        const target = targets.get(id);
        return !climate && !fan && target && Date.now() - target.observedAt < 90_000
            ? sendMatterPower(address, target, power, expiresAt) : false;
    }) : null;
    if (receive) void (async () => {
        while (true) {
            try { if (targets.size) await receive(); }
            catch { console.warn("KuuTune: Matter power synchronization failed."); }
            await delay(3000);
        }
    })();
    while (true) {
        try {
            const devices = await discoverMatter(address);
            const next = new Map();
            allowed.clear();
            for (const device of devices) {
                for (const endpoint of device.endpoints) {
                    if (endpoint.capability !== "power") continue;
                    if (!announced.has(endpoint.id)) {
                        announced.add(endpoint.id);
                        console.info(`KuuTune: Matter ON/OFF candidate ${endpoint.id} (${device.name}).`);
                    }
                    if (endpoint.available && approved.has(endpoint.id)) {
                        endpoint.entityId = endpoint.id;
                        allowed.add(endpoint.id);
                        next.set(endpoint.id, { ...endpoint.matter, observedAt: Date.now() });
                    }
                }
            }
            await publish(devices);
            targets = next;
            console.info(`KuuTune: synchronized ${devices.length} Matter device(s).`);
        } catch {
            targets.clear();
            console.warn("KuuTune: Matter synchronization failed; retrying in 60 seconds.");
        }
        await delay(60_000);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    run(process.argv[2]).catch(() => {
        console.error("KuuTune: invalid or unreadable Connector configuration.");
        process.exitCode = 1;
    });
}
