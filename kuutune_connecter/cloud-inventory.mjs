// SPDX-License-Identifier: Apache-2.0
const ORIGINS = new Map([
    ["dev", "https://kuutune-api-dev.kuroserver.net"],
    ["production", "https://kuutune-api.kuroserver.net"],
]);

export function createInventoryPublisher(settings, fetchRequest = fetch, allowed = new Set()) {
    if (!settings || !settings.environment || settings.environment === "disabled") return null;
    const origin = ORIGINS.get(settings.environment);
    if (!origin || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(settings.id) ||
        !/^[0-9a-f]{64}$/i.test(settings.secret)) {
        throw new TypeError("Invalid KuuTune cloud connector settings");
    }
    const url = `${origin}/api/connector/v1/inventory/${settings.id}`;
    return async (discovery, derivedMatterPower = new Set()) => {
        const devices = discovery.map(({ id, name, endpoints, cloudId, controlCloudId }) => ({
            id,
            name: name.slice(0, 160),
            ...(cloudId ? { cloudId } : {}),
            ...(controlCloudId && endpoints.some(endpoint => allowed.has(endpoint.entityId) || derivedMatterPower.has(endpoint.entityId)) ? { controlCloudId } : {}),
            endpoints: endpoints.map(({ id, entityId, transport, capability, available: detected, reading, powerOn,
                climateFanFallbackOff, climateModes, fanSpeed, fanPercentage, climateReading, homeAssistantIntegration,
                humidifierOutput, humidifierPercentage, matterPowerSourceId }) => {
                const derived = derivedMatterPower.has(entityId);
                const available = detected && !(derived && transport === "matter" && !allowed.has(entityId));
                return {
                    id, transport, capability, available,
                    ...(homeAssistantIntegration ? { homeAssistantIntegration } : {}),
                    ...(["power", "climate"].includes(capability) && (allowed.has(entityId) || derived) ? { controllable: true } : {}),
                    ...(derived && transport === "matter" && matterPowerSourceId ? { matterPowerSourceId } : {}),
                    ...(capability === "power" && available && typeof powerOn === "boolean" ? { powerOn } : {}),
                    ...(capability === "climate" && available && allowed.has(entityId) && climateFanFallbackOff === true
                    ? { climateFanFallbackOff: true } : {}),
                    ...(capability === "climate" && available && allowed.has(entityId) && climateModes?.length ? { climateModes } : {}),
                    ...(transport === "matter-direct" && capability === "climate" && available &&
                    allowed.has(entityId) && climateReading ? { climateReading } : {}),
                    ...(capability === "power" && available && allowed.has(entityId) && fanSpeed === true
                    ? { fanSpeed: true, ...(fanPercentage !== undefined ? { fanPercentage } : {}) } : {}),
                    ...(capability === "power" && available && allowed.has(entityId) && humidifierOutput === true
                    ? { humidifierOutput: true, ...(humidifierPercentage !== undefined ? { humidifierPercentage } : {}) } : {}),
                    ...(available && reading?.fresh && ["temperature", "humidity"].includes(capability)
                    ? { value: reading.value, measuredAt: reading.timestamp } : {}),
                };
            }),
        }));
        const body = JSON.stringify(devices);
        if (devices.length > 200 || Buffer.byteLength(body) > 96 * 1024) {
            throw new RangeError("KuuTune inventory limit exceeded");
        }
        const response = await fetchRequest(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${settings.secret}`, "Content-Type": "application/json" },
            body,
            redirect: "error",
            signal: AbortSignal.timeout(10_000),
        });
        if (response.status !== 204) throw new Error(`KuuTune inventory HTTP ${response.status}`);
    };
}

export function createPowerReceiver(settings, dispatch, fetchRequest = fetch) {
    if (!settings?.receive_power || settings.environment === "disabled") return null;
    const origin = ORIGINS.get(settings.environment);
    if (!origin || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(settings.id) ||
        !/^[0-9a-f]{64}$/i.test(settings.secret)) throw new TypeError("Invalid KuuTune cloud connector settings");
    const url = `${origin}/api/connector/v1/power/${settings.id}`;
    const post = target => fetchRequest(target, {
        method: "POST",
        headers: { Authorization: `Bearer ${settings.secret}` },
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
    });
    const recent = new Map();
    return async () => {
        const response = await post(`${url}?fan=true&humidifier=true`);
        if (response.status === 204) return;
        if (response.status !== 200) throw new Error(`KuuTune power HTTP ${response.status}`);
        const command = await response.json();
        const climate = command.climateMode != null;
        const fan = command.fanPercentage != null;
        const humidifier = command.humidifierPercentage != null;
        const validClimate = ["heat", "cool", "auto"].includes(command.climateMode)
            ? Number.isFinite(command.temperatureC) && command.temperatureC >= 10 && command.temperatureC <= 35
            : ["off", "fan_only"].includes(command.climateMode) && command.temperatureC == null;
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command.id) ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command.endpointId) ||
            (climate ? !validClimate || fan || humidifier : typeof command.powerOn !== "boolean") ||
            (fan && (!Number.isInteger(command.fanPercentage) || command.fanPercentage < 0 || command.fanPercentage > 100 ||
                command.powerOn !== (command.fanPercentage > 0))) ||
            (humidifier && (fan || !Number.isInteger(command.humidifierPercentage) || command.humidifierPercentage < 0 ||
                command.humidifierPercentage > 100 || command.powerOn !== (command.humidifierPercentage > 0)))) return;
        const now = Date.now();
        const expires = Date.parse(command.expiresAt);
        for (const [id, until] of recent) if (until <= now) recent.delete(id);
        if (recent.has(command.id) || !Number.isFinite(expires) || expires <= now || expires > now + 20_000) return;
        recent.set(command.id, expires);
        let accepted = false;
        try {
            const endpointId = command.endpointId.replaceAll("-", "").toLowerCase();
            accepted = (await dispatch(endpointId, command.powerOn,
                climate ? { mode: command.climateMode, temperatureC: command.temperatureC, expiresAt: expires } : null,
                fan ? { percentage: command.fanPercentage, expiresAt: expires } : null, expires,
                humidifier ? { percentage: command.humidifierPercentage, expiresAt: expires } : null)) === true;
        }
        catch { /* The request may have reached Home Assistant. Never issue it again. */ }
        const receipt = await post(`${url}/${command.id}/${accepted ? 1 : 0}`);
        if (!receipt.ok) throw new Error(`KuuTune receipt HTTP ${receipt.status}`);
    };
}
