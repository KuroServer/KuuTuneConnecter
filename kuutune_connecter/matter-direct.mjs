// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

const ATTRIBUTE = new Map([["temperature", "1026/0"], ["humidity", "1029/0"], ["power", "6/0"], ["climate", "513/0"]]);
const MATTER_ID = /^([0-9a-f]{16})-([0-9a-f]{16})-(?:MatterNodeDevice|\d+)-(\d+)-.+-(1026|1029|6|513)-0$/i;

export function matterServerAddress(address, { standalone = false } = {}) {
    const url = new URL(address);
    const octets = url.hostname.split(".").map(Number);
    const privateIPv4 = octets.length === 4 && (octets[0] === 10 ||
        octets[0] === 192 && octets[1] === 168 ||
        octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
    if (url.protocol !== "ws:" || url.port !== "5580" || url.pathname !== "/ws" ||
        url.username || url.password || url.search || url.hash ||
        url.hostname !== "core-matter-server" && !privateIPv4 && !(standalone && url.hostname === "127.0.0.1")) {
        throw new TypeError("Matter Server must use its local WebSocket endpoint");
    }
    return url.href;
}

export async function readMatterDirect(address, devices, openSocket = url => new WebSocket(url), now = Date.now, approvedPower = new Map(), approvedClimate = new Map()) {
    const targets = devices.flatMap(device => device.endpoints.flatMap(endpoint => {
        const match = endpoint.transport === "matter" && MATTER_ID.exec(endpoint.matterId ?? "");
        if (!match || ATTRIBUTE.get(endpoint.capability) !== match[4] + "/0") return [];
        const [, fabric, node, endpointNumber] = match;
        const power = endpoint.capability === "power";
        const linkedPower = approvedPower.has(endpoint.matterPowerAuthorizedBy);
        if (power && (!/^switch\./.test(endpoint.entityId) ||
            !linkedPower && (!approvedPower.has(endpoint.entityId) || !/-(MatterPlug|MatterSwitch|MatterPowerToggle)-6-0$/i.test(endpoint.matterId)))) return [];
        const climate = endpoint.capability === "climate";
        if (climate && (!approvedClimate.has(endpoint.entityId) ||
            !/^climate\./.test(endpoint.entityId) || !/-MatterThermostat-513-0$/i.test(endpoint.matterId))) return [];
        const nodeId = Number(BigInt("0x" + node));
        if (!Number.isSafeInteger(nodeId) || nodeId < 1 || Number(endpointNumber) > 65535) return [];
        return [{ device, endpoint, fabric: fabric.toUpperCase(), nodeId, path: endpointNumber + "/" + match[4] + "/0" }];
    }));
    if (!targets.length) return devices;
    const socket = openSocket(matterServerAddress(address));
    try {
        await new Promise((resolve, reject) => {
            const pending = new Map();
            let started = false;
            const timeout = setTimeout(() => finish(), 8_000);
            function finish(error) {
                clearTimeout(timeout);
                if (error) reject(error);
                else resolve();
            }
            const failed = () => finish(new Error("Matter Server connection failed"));
            socket.addEventListener("error", failed, { once: true });
            socket.addEventListener("close", failed, { once: true });
            socket.addEventListener("message", ({ data }) => {
                try {
                    const message = JSON.parse(data, (key, value, context) => key === "compressed_fabric_id" &&
                        /^\d+$/.test(context?.source ?? "") ? BigInt(context.source) : value);
                    if (!started && typeof message.compressed_fabric_id === "bigint") {
                        started = true;
                        const fabric = message.compressed_fabric_id.toString(16).toUpperCase().padStart(16, "0");
                        const byNode = new Map();
                        for (const target of targets.filter(target => target.fabric === fabric)) {
                            if (!byNode.has(target.nodeId)) byNode.set(target.nodeId, []);
                            byNode.get(target.nodeId).push(target);
                        }
                        for (const [nodeId, endpoints] of byNode) pending.set(String(nodeId), endpoints);
                        for (const [nodeId, endpoints] of byNode) socket.send(JSON.stringify({
                            message_id: String(nodeId), command: "read_attribute",
                            args: { node_id: nodeId, attribute_path: [...new Set(endpoints.flatMap(attributePaths))] },
                        }));
                        if (!pending.size) finish();
                    } else if (pending.has(message.message_id)) {
                        const endpoints = pending.get(message.message_id);
                        pending.delete(message.message_id);
                        for (const target of endpoints) {
                            const raw = message.result?.[target.path];
                            if (target.endpoint.capability === "climate") {
                                const ep = Number(target.path.split("/")[0]);
                                const read = attribute => message.result?.[ep + "/513/" + attribute];
                                const modes = target.endpoint.climateModes ?? [];
                                if (!Number.isInteger(read(28)) || !modes.includes("off")) continue;
                                const climateModes = ["off"];
                                for (const [mode, feature, setpoint, min, max, minLimit, maxLimit] of [
                                    ["heat", 1, 18, 3, 4, 21, 22], ["cool", 2, 17, 5, 6, 23, 24],
                                ]) {
                                    if (modes.includes(mode) && Number.isInteger(read(65532)) && (read(65532) & feature) &&
                                        Number.isInteger(read(setpoint)) && Number.isInteger(read(min)) && Number.isInteger(read(max)) &&
                                        Math.max(read(min), read(minLimit) ?? read(min)) <= 1600 &&
                                        Math.min(read(max), read(maxLimit) ?? read(max)) >= 3000) climateModes.push(mode);
                                }
                                const id = createHash("sha256").update("matter-climate:" + target.endpoint.id.toLowerCase()).digest("hex").slice(0, 32);
                                const mode = { 0: "off", 3: "cool", 4: "heat" }[read(28)];
                                const setpoint = mode === "heat" ? read(18) : mode === "cool" ? read(17) : null;
                                const climateReading = mode ? {
                                    mode, observedAt: new Date(now()).toISOString(),
                                    ...(Number.isInteger(setpoint) && setpoint >= -27315 && setpoint <= 32767
                                        ? { setpointC: setpoint / 100 } : {}),
                                } : undefined;
                                target.device.endpoints.push({ id, entityId: target.endpoint.entityId,
                                    transport: "matter-direct", capability: "climate", available: true, climateModes, climateReading,
                                    matterClimate: { fabric: BigInt("0x" + target.fabric).toString(), nodeId: target.nodeId, endpoint: ep, modes: climateModes } });
                                continue;
                            }
                            const temperature = target.endpoint.capability === "temperature";
                            if (target.endpoint.capability === "power") {
                                const path = target.path.split("/");
                                const accepted = message.result?.[path[0] + "/6/65529"];
                                if (typeof raw === "boolean" && Array.isArray(accepted) && accepted.includes(0) && accepted.includes(1)) {
                                    const id = createHash("sha256").update("matter-power:" + target.endpoint.id.toLowerCase()).digest("hex").slice(0, 32);
                                    target.device.endpoints.push({ id, entityId: target.endpoint.entityId,
                                        transport: "matter-direct", capability: "power", available: true, powerOn: raw,
                                        matterPowerAuthorizedBy: target.endpoint.matterPowerAuthorizedBy,
                                        matterPower: { fabric: BigInt("0x" + target.fabric).toString(), nodeId: target.nodeId, endpoint: Number(path[0]) } });
                                }
                                continue;
                            }
                            const valid = Number.isInteger(raw) &&
                                (temperature ? raw >= -10000 && raw <= 15000 : raw >= 0 && raw <= 10000);
                            const id = createHash("sha256").update("matter-direct:" + target.endpoint.id).digest("hex").slice(0, 32);
                            target.device.endpoints.push({
                                id, transport: "matter-direct", capability: target.endpoint.capability, available: valid,
                                reading: valid ? { value: raw / 100, timestamp: new Date(now()).toISOString(), fresh: true } : null,
                            });
                        }
                        if (!pending.size) finish();
                    }
                } catch { failed(); }
            });
        });
    } finally {
        socket.close();
    }
    return devices;
}


function attributePaths({ endpoint, path }) {
    if (endpoint.capability === "power") return [path, path.replace(/0$/, "65529")];
    if (endpoint.capability === "climate")
        return [3, 4, 5, 6, 17, 18, 21, 22, 23, 24, 28, 65532].map(id => path.replace(/0$/, String(id)));
    return [path];
}

export async function sendMatterClimate(address, target, { mode, temperatureC, expiresAt },
    openSocket = url => new WebSocket(url), now = Date.now) {
    const systemMode = new Map([["off", 0], ["cool", 3], ["heat", 4]]).get(mode);
    if (systemMode === undefined || !target.modes.includes(mode) || !Number.isFinite(expiresAt) || now() >= expiresAt ||
        (mode === "off" ? temperatureC != null : !Number.isFinite(temperatureC) || temperatureC < 16 || temperatureC > 30)) return false;
    const writes = mode === "off" ? [[28, systemMode]] :
        [[mode === "heat" ? 18 : 17, Math.round(temperatureC * 100)], [28, systemMode]];
    const socket = openSocket(matterServerAddress(address));
    try {
        return await new Promise(resolve => {
            let step = -1;
            let done = false;
            const finish = result => { done = true; clearTimeout(timer); resolve(result); };
            const timer = setTimeout(() => finish(false), Math.min(8000, expiresAt - now()));
            function next() {
                if (++step === writes.length) return finish(true);
                if (now() >= expiresAt) return finish(false);
                const [attribute, value] = writes[step];
                socket.send(JSON.stringify({ message_id: String(step), command: "write_attribute", args: {
                    node_id: target.nodeId, attribute_path: target.endpoint + "/513/" + attribute, value,
                } }));
            }
            socket.addEventListener("error", () => finish(false), { once: true });
            socket.addEventListener("close", () => finish(false), { once: true });
            socket.addEventListener("message", ({ data }) => {
                if (done) return;
                try {
                    const message = JSON.parse(data, (key, value, context) => key === "compressed_fabric_id" &&
                        /^\d+$/.test(context?.source ?? "") ? context.source : value);
                    if (step === -1 && message.compressed_fabric_id !== undefined) {
                        if (message.compressed_fabric_id !== target.fabric) return finish(false);
                        next();
                    } else if (step >= 0 && message.message_id === String(step)) {
                        if (message.error_code !== undefined || !Array.isArray(message.result) ||
                            message.result.length !== 1 || message.result[0]?.Status !== 0) return finish(false);
                        next();
                    }
                } catch { finish(false); }
            });
        });
    } finally { socket.close(); }
}
