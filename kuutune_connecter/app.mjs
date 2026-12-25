// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { HomeAssistantProvider } from "./home-assistant.mjs";
import { discoverDevices } from "./discovery.mjs";
import { createInventoryPublisher, createPowerReceiver } from "./cloud-inventory.mjs";
import { matterServerAddress, readMatterDirect, sendMatterClimate } from "./matter-direct.mjs";

import { sendMatterPower } from "./matter-standalone.mjs";

const { devices, cloud, matter_server } = JSON.parse(await readFile("/data/options.json", "utf8"));
const matterAddress = matterServerAddress(matter_server || "ws://core-matter-server:5580/ws");
const provider = new HomeAssistantProvider({ token: process.env.SUPERVISOR_TOKEN, devices });
const panel = await readFile(new URL("panel.html", import.meta.url));
const script = await readFile(new URL("panel.js", import.meta.url));
const activeCommands = new Set();
let discoveryInProgress;
let lastMatterTopology = [];
const authorizedPower = new Map(devices.filter(device => device.power).map(device => [device.power, device.id]));
const authorizedClimate = new Map(devices.filter(device => device.climate).map(device => [device.climate, device.id]));
const publishInventory = createInventoryPublisher(cloud, fetch,
    cloud?.receive_power ? new Set([...authorizedPower.keys(), ...authorizedClimate.keys()]) : new Set());
let commandTargets = new Map();
const receivePower = createPowerReceiver(cloud, async (endpoint, powerOn, climate, fan, expiresAt, humidifier) => {
    const target = commandTargets.get(endpoint);
    if (!target || activeCommands.has(target.id) || (target.capability === "climate") !== Boolean(climate)) return false;
    const device = target.id;
    activeCommands.add(device);
    try {
        if (target.matterPower) return !fan && !humidifier && await sendMatterPower(matterAddress, target.matterPower, powerOn, expiresAt);
        if (target.matterClimate) return await sendMatterClimate(matterAddress, target.matterClimate, climate);
        if (climate) await provider.setClimate(device, climate.mode, climate.temperatureC, climate.expiresAt);
        else if (fan) await provider.setFanSpeed(device, fan.percentage, fan.expiresAt);
        else if (humidifier) {
            if (target.homeAssistantIntegration !== "switchbot-bluetooth") return false;
            await provider.setHumidifierOutput(device, humidifier.percentage, humidifier.expiresAt);
        }
        else await provider.setPower(device, powerOn);
        return true;
    } finally {
        activeCommands.delete(device);
    }
});

function discover() {
    discoveryInProgress ??= discoverDevices(process.env.SUPERVISOR_TOKEN, devices)
        .then(result => {
            lastMatterTopology = result.map(device => ({
                ...device,
                endpoints: device.endpoints.map(endpoint => ({
                    ...endpoint, available: false, reading: null, powerOn: undefined, fanPercentage: undefined,
                })),
            }));
            return result;
        })
        .catch(() => {
            console.warn("KuuTune: Home Assistant discovery failed.");
            return structuredClone(lastMatterTopology);
        })
        .then(async result => {
            try { return await readMatterDirect(matterAddress, result, undefined, undefined, cloud?.receive_power ? authorizedPower : undefined,
                cloud?.receive_power ? authorizedClimate : undefined); }
            catch { console.warn("KuuTune: Matter Server read failed."); return result; }
        })
        .finally(() => { discoveryInProgress = undefined; });
    return discoveryInProgress;
}

async function syncInventory() {
    try {
        const discovery = await discover();
        commandTargets = new Map(discovery.flatMap(device => device.endpoints.flatMap(endpoint => {
            if (!endpoint.available) return [];
            const id = endpoint.capability === "power" ? authorizedPower.get(endpoint.entityId) ??
                (endpoint.matterPower ? authorizedPower.get(endpoint.matterPowerAuthorizedBy) : undefined)
                : endpoint.capability === "climate" ? authorizedClimate.get(endpoint.entityId) : undefined;
            return id ? [[endpoint.id.toLowerCase(), { id, capability: endpoint.capability, matterPower: endpoint.matterPower,
                matterClimate: endpoint.matterClimate, homeAssistantIntegration: endpoint.homeAssistantIntegration }]] : [];
        })));
        const derivedMatterPower = new Set(discovery.flatMap(device => device.endpoints
            .filter(endpoint => cloud?.receive_power && authorizedPower.has(endpoint.matterPowerAuthorizedBy))
            .map(endpoint => endpoint.entityId)));
        await publishInventory(discovery, derivedMatterPower);
    } catch {
        commandTargets.clear();
        console.warn("KuuTune: inventory synchronization failed.");
    } finally {
        setTimeout(syncInventory, 60_000).unref();
    }
}

async function pollPower() {
    try { if (commandTargets.size) await receivePower(); }
    catch { console.warn("KuuTune: power synchronization failed."); }
    finally { setTimeout(pollPower, 3000).unref(); }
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
if (receivePower) void pollPower();

function sendJson(response, status, data) {
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}
