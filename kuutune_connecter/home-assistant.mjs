// SPDX-License-Identifier: Apache-2.0
const SUPERVISOR_API = "http://supervisor/core/api/";
const SENSOR_ID = /^sensor\.[a-z0-9_]+$/;
const SWITCH_ID = /^(switch|fan|humidifier)\.[a-z0-9_]+$/;
const MAX_READING_AGE_MS = 5 * 60_000;

export class HomeAssistantProvider {
    #token;
    #devices = new Map();
    #fetch;
    #now;

    constructor({ token, devices, fetchRequest = fetch, now = Date.now }) {
        if (typeof token !== "string" || !token.trim() || !Array.isArray(devices)) {
            throw new TypeError("A Supervisor token and device configuration are required");
        }
        this.#token = token;
        this.#fetch = fetchRequest;
        this.#now = now;

        const assigned = new Set();
        for (const { id, temperature, humidity, power } of devices) {
            if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/.test(id) || this.#devices.has(id)) {
                throw new TypeError("Each device requires a unique local identifier");
            }
            if (!temperature && !humidity && !power) {
                throw new TypeError("Each device requires at least one supported entity");
            }
            declareSensor(temperature, assigned);
            declareSensor(humidity, assigned);
            if (power !== undefined) {
                if (typeof power !== "string" || !SWITCH_ID.test(power) || assigned.has(power)) {
                    throw new TypeError("Each power entity must be supported and assigned only once");
                }
                assigned.add(power);
            }
            this.#devices.set(id, { temperature, humidity, power });
        }
    }

    async read(id) {
        const snapshot = await this.readSnapshot(id);
        return {
            temperatureC: snapshot.temperature?.fresh ? snapshot.temperature.value : null,
            relativeHumidity: snapshot.humidity?.fresh ? snapshot.humidity.value : null,
        };
    }

    async readSnapshot(id) {
        const { temperature, humidity } = this.#device(id);
        const [temperatureState, humidityState] = await Promise.all([
            this.#readSensor(temperature, "temperature"),
            this.#readSensor(humidity, "humidity"),
        ]);
        return { temperature: temperatureState, humidity: humidityState };
    }

    async setPower(id, on) {
        const { power } = this.#device(id);
        if (!power || typeof on !== "boolean") {
            throw new TypeError("An enabled power entity and boolean command are required");
        }
        const domain = power.split(".")[0];
        const service = on ? "turn_on" : "turn_off";
        await this.#request(`services/${domain}/${service}`, { entity_id: power });
    }

    #device(id) {
        const device = this.#devices.get(id);
        if (!device) throw new RangeError("Unknown local device");
        return device;
    }

    async #readSensor(entityId, deviceClass) {
        if (!entityId) return null;
        const response = await this.#request(`states/${entityId}`);
        const state = await response.json();
        return state.entity_id === entityId ? parseSensorState(state, deviceClass, this.#now()) : null;
    }

    async #request(path, payload) {
        const response = await this.#fetch(new URL(path, SUPERVISOR_API), {
            method: payload === undefined ? "GET" : "POST",
            headers: {
                Authorization: `Bearer ${this.#token}`,
                "Content-Type": "application/json",
            },
            body: payload === undefined ? undefined : JSON.stringify(payload),
            redirect: "error",
            signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error(`Home Assistant returned HTTP ${response.status}`);
        return response;
    }
}

export function parseSensorState(state, deviceClass, now = Date.now()) {
    const attributes = state.attributes;
    if (attributes?.device_class !== deviceClass || typeof state.state !== "string" || !state.state.trim()) return null;
    const timestamp = state.last_reported ?? state.last_updated;
    const age = now - Date.parse(timestamp);
    if (!Number.isFinite(age) || age < -10_000) return null;
    const value = Number(state.state);
    if (!Number.isFinite(value)) return null;
    const unit = attributes.unit_of_measurement;
    const reading = { value, timestamp, fresh: age <= MAX_READING_AGE_MS };
    if (deviceClass === "humidity") return unit === "%" && value >= 0 && value <= 100 ? reading : null;
    if (unit === "°C") return reading;
    if (unit === "°F") return { ...reading, value: (value - 32) * 5 / 9 };
    if (unit === "K") return { ...reading, value: value - 273.15 };
    return null;
}

function declareSensor(entityId, assigned) {
    if (entityId === undefined) return;
    if (typeof entityId !== "string" || !SENSOR_ID.test(entityId) || assigned.has(entityId)) {
        throw new TypeError("Each sensor entity must be valid and assigned only once");
    }
    assigned.add(entityId);
}
