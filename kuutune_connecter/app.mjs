// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { HomeAssistantProvider } from "./home-assistant.mjs";
import { discoverDevices } from "./discovery.mjs";
import { createInventoryPublisher } from "./cloud-inventory.mjs";

const { devices, cloud } = JSON.parse(await readFile("/data/options.json", "utf8"));
const provider = new HomeAssistantProvider({ token: process.env.SUPERVISOR_TOKEN, devices });
const panel = await readFile(new URL("panel.html", import.meta.url));
const script = await readFile(new URL("panel.js", import.meta.url));
const activeCommands = new Set();
let discoveryInProgress;
const publishInventory = createInventoryPublisher(cloud);

function discover() {
    discoveryInProgress ??= discoverDevices(process.env.SUPERVISOR_TOKEN, devices)
        .finally(() => { discoveryInProgress = undefined; });
    return discoveryInProgress;
}

async function syncInventory() {
    try {
        await publishInventory(await discover());
    } catch {
        console.warn("KuuTune: inventory synchronization failed.");
    } finally {
        setTimeout(syncInventory, 60_000).unref();
    }
}

const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
    if (!["172.30.32.2", "::ffff:172.30.32.2"].includes(request.socket.remoteAddress)) {
        response.writeHead(403).end();
        return;
    }

    try {
        if (request.method === "GET" && request.url === "/") {
            response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(panel);
            return;
        }
        if (request.method === "GET" && request.url === "/panel.js") {
            response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(script);
            return;
        }
        if (request.method === "GET" && request.url === "/devices") {
            const readings = await Promise.all(devices.map(async device => {
                try {
                    return { id: device.id, power: Boolean(device.power), ...(await provider.readSnapshot(device.id)) };
                } catch {
                    return { id: device.id, power: Boolean(device.power), readError: true };
                }
            }));
            sendJson(response, 200, readings);
            return;
        }
        if (request.method === "GET" && request.url === "/discover") {
            sendJson(response, 200, await discover());
            return;
        }
        const power = /^\/devices\/([a-z0-9_-]{1,64})\/power\/(on|off)$/.exec(request.url);
        if (request.method === "POST" && power && request.headers["x-kuutune-action"] === "power") {
            const [, id, state] = power;
            if (!devices.some(device => device.id === id && device.power)) {
                response.writeHead(404).end();
                return;
            }
            if (activeCommands.has(id)) {
                response.writeHead(409).end();
                return;
            }
            activeCommands.add(id);
            try {
                await provider.setPower(id, state === "on");
            } finally {
                activeCommands.delete(id);
            }
            response.writeHead(204).end();
            return;
        }
        response.writeHead(404).end();
    } catch {
        response.writeHead(502).end();
    }
});
server.listen(8099, "0.0.0.0");
if (publishInventory) void syncInventory();

function sendJson(response, status, data) {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}
