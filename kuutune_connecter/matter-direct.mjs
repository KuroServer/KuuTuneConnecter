// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

const ATTRIBUTE = new Map([["temperature", "1026/0"], ["humidity", "1029/0"], ["power", "6/0"]]);
const MATTER_ID = /^([0-9a-f]{16})-([0-9a-f]{16})-(?:MatterNodeDevice|\d+)-(\d+)-.+-(1026|1029|6)-0$/i;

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

export async function readMatterDirect(address, devices, openSocket = url => new WebSocket(url), now = Date.now, approvedPower = new Map()) {
    const targets = devices.flatMap(device => device.endpoints.flatMap(endpoint => {
        const match = endpoint.transport === "matter" && MATTER_ID.exec(endpoint.matterId ?? "");
        if (!match || ATTRIBUTE.get(endpoint.capability) !== match[4] + "/0") return [];
        const [, fabric, node, endpointNumber] = match;
        const power = endpoint.capability === "power";
        if (power && (!approvedPower.has(endpoint.entityId) || !endpoint.available ||
            !/^switch\./.test(endpoint.entityId) || !/-(MatterPlug|MatterSwitch|MatterPowerToggle)-6-0$/i.test(endpoint.matterId))) return [];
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
                            args: { node_id: nodeId, attribute_path: [...new Set(endpoints.flatMap(target => target.endpoint.capability === "power" ? [target.path, target.path.replace(/0$/, "65529")] : [target.path]))] },
                        }));
                        if (!pending.size) finish();
                    } else if (pending.has(message.message_id)) {
                        const endpoints = pending.get(message.message_id);
                        pending.delete(message.message_id);
                        for (const target of endpoints) {
                            const raw = message.result?.[target.path];
                            const temperature = target.endpoint.capability === "temperature";
                            if (target.endpoint.capability === "power") {
                                const path = target.path.split("/");
                                const accepted = message.result?.[path[0] + "/6/65529"];
                                if (typeof raw === "boolean" && Array.isArray(accepted) && accepted.includes(0) && accepted.includes(1)) {
                                    const id = createHash("sha256").update("matter-power:" + target.endpoint.id.toLowerCase()).digest("hex").slice(0, 32);
                                    target.device.endpoints.push({ id, entityId: target.endpoint.entityId,
                                        transport: "matter-direct", capability: "power", available: true, powerOn: raw,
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
