// SPDX-License-Identifier: Apache-2.0
const ORIGINS = new Map([
    ["dev", "https://kuutune-api-dev.kuroserver.net"],
    ["production", "https://kuutune-api.kuroserver.net"],
]);

export function createInventoryPublisher(settings, fetchRequest = fetch) {
    if (!settings || !settings.environment || settings.environment === "disabled") return null;
    const origin = ORIGINS.get(settings.environment);
    if (!origin || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(settings.id) ||
        !/^[0-9a-f]{64}$/i.test(settings.secret)) {
        throw new TypeError("Invalid KuuTune cloud connector settings");
    }
    const url = `${origin}/api/connector/v1/inventory/${settings.id}`;
    return async discovery => {
        const devices = discovery.map(({ id, name, endpoints }) => ({
            id,
            name: name.slice(0, 160),
            endpoints: endpoints.map(({ id, transport, capability, available }) => ({ id, transport, capability, available })),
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
