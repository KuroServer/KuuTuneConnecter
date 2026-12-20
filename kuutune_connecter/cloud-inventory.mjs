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
    return async discovery => {
        const devices = discovery.map(({ id, name, endpoints, cloudId }) => ({
            id,
            name: name.slice(0, 160),
            ...(cloudId ? { cloudId } : {}),
            endpoints: endpoints.map(({ id, entityId, transport, capability, available, reading, powerOn }) => ({
                id, transport, capability, available,
                ...(["power", "climate"].includes(capability) && allowed.has(entityId) ? { controllable: true } : {}),
                ...(capability === "power" && available && typeof powerOn === "boolean" ? { powerOn } : {}),
                ...(available && reading?.fresh && ["temperature", "humidity"].includes(capability)
                    ? { value: reading.value, measuredAt: reading.timestamp } : {}),
            })),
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
        const response = await post(url);
        if (response.status === 204) return;
        if (response.status !== 200) throw new Error(`KuuTune power HTTP ${response.status}`);
        const command = await response.json();
        const climate = command.climateMode != null;
        const validClimate = ["heat", "cool", "auto"].includes(command.climateMode)
            ? Number.isFinite(command.temperatureC) && command.temperatureC >= 10 && command.temperatureC <= 35
            : ["off", "fan_only"].includes(command.climateMode) && command.temperatureC == null;
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command.id) ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(command.endpointId) ||
            (climate ? !validClimate : typeof command.powerOn !== "boolean")) return;
        const now = Date.now();
        const expires = Date.parse(command.expiresAt);
        for (const [id, until] of recent) if (until <= now) recent.delete(id);
        if (recent.has(command.id) || !Number.isFinite(expires) || expires <= now || expires > now + 20_000) return;
        recent.set(command.id, expires);
        let accepted = false;
        try {
            const endpointId = command.endpointId.replaceAll("-", "").toLowerCase();
            accepted = (await dispatch(endpointId, command.powerOn,
                climate ? { mode: command.climateMode, temperatureC: command.temperatureC, expiresAt: expires } : null)) === true;
        }
        catch { /* The request may have reached Home Assistant. Never issue it again. */ }
        const receipt = await post(`${url}/${command.id}/${accepted ? 1 : 0}`);
        if (!receipt.ok) throw new Error(`KuuTune receipt HTTP ${receipt.status}`);
    };
}
