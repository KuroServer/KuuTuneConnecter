// SPDX-License-Identifier: Apache-2.0
const SUPERVISOR_API = "http://supervisor/core/api/";
const SENSOR_ID = /^sensor\.[a-z0-9_]+$/;
const SWITCH_ID = /^(switch|fan|humidifier)\.[a-z0-9_]+$/;
const CLIMATE_ID = /^climate\.[a-z0-9_]+$/;
export const CLIMATE_MODES = new Set(["off", "heat", "cool", "auto", "fan_only"]);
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
        for (const { id, temperature, humidity, power, climate, climate_fan_fallback, humidifier_output } of devices) {
            if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/.test(id) || this.#devices.has(id)) {
                throw new TypeError("Each device requires a unique local identifier");
            }
            if (!temperature && !humidity && !power && !climate) {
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
            if (climate !== undefined && (typeof climate !== "string" || !CLIMATE_ID.test(climate) || assigned.has(climate))) {
                throw new TypeError("Each climate entity must be supported and assigned only once");
            }
            if (climate) assigned.add(climate);
            if (climate_fan_fallback !== undefined && (!climate || climate_fan_fallback !== "off")) {
                throw new TypeError("The off fallback requires an approved climate entity");
            }
            if (humidifier_output === true && !power?.startsWith("humidifier.")) {
                throw new TypeError("Humidifier output requires an approved humidifier entity");
            }
            this.#devices.set(id, { temperature, humidity, power, climate, humidifierOutput: humidifier_output === true });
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

    async setFanSpeed(id, percentage, expiresAt) {
        const { power } = this.#device(id);
        if (!power?.startsWith("fan.") || !Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
            throw new TypeError("An enabled fan entity and valid percentage are required");
        }
        const state = await (await this.#request("states/" + power)).json();
        if (state.entity_id !== power || !["on", "off"].includes(state.state) ||
            !Number.isInteger(state.attributes?.supported_features) || !(state.attributes.supported_features & 1) ||
            this.#now() >= expiresAt) throw new RangeError("Fan speed control is unavailable or expired");
        if (percentage === 0) await this.#request("services/fan/turn_off", { entity_id: power });
        else await this.#request("services/fan/set_percentage", { entity_id: power, percentage });
    }

    async setHumidifierOutput(id, percentage, expiresAt) {
        const { power, humidifierOutput } = this.#device(id);
        if (!humidifierOutput || !Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
            throw new TypeError("An enabled humidifier and valid output percentage are required");
        }
        const state = await (await this.#request("states/" + power)).json();
        if (state.entity_id !== power || !["on", "off"].includes(state.state) || this.#now() >= expiresAt ||
            (percentage > 0 && state.attributes?.mode !== "normal")) {
            throw new RangeError("Humidifier output is unavailable or expired");
        }
        const payload = { entity_id: power };
        if (percentage === 0) {
            await this.#request("services/humidifier/turn_off", payload);
            return;
        }
        await this.#request("services/humidifier/set_humidity", { ...payload, humidity: percentage });
        if (state.state === "off") {
            if (this.#now() >= expiresAt) throw new RangeError("Humidifier output command expired before startup");
            await this.#request("services/humidifier/turn_on", payload);
        }
    }

    #device(id) {
        const device = this.#devices.get(id);
        if (!device) throw new RangeError("Unknown local device");
        return device;
    }

    async setClimate(id, mode, temperatureC, expiresAt = Infinity) {
        const { climate } = this.#device(id);
        if (!climate || !CLIMATE_MODES.has(mode)) throw new TypeError("An enabled climate entity and mode are required");
        const state = await (await this.#request("states/" + climate)).json();
        if (state.entity_id !== climate || ["unavailable", "unknown"].includes(state.state) ||
            !state.attributes?.hvac_modes?.includes(mode)) {
            throw new RangeError("Requested HVAC mode is unavailable");
        }
        if (mode === "off" || mode === "fan_only") {
            if (temperatureC != null) throw new RangeError("This HVAC mode has no target temperature");
            if (this.#now() >= expiresAt) throw new RangeError("Climate command expired");
            await this.#request("services/climate/set_hvac_mode", { entity_id: climate, hvac_mode: mode });
            return;
        }
        if (!Number.isFinite(temperatureC) || temperatureC < 10 || temperatureC > 35 ||
            !Number.isInteger(state.attributes.supported_features) || !(state.attributes.supported_features & 1)) {
            throw new RangeError("Target temperature control is unavailable");
        }
        const system = await (await this.#request("config")).json();
        const unit = system.unit_system?.temperature;
        const temperature = unit === "°C" ? temperatureC : unit === "°F" ? temperatureC * 9 / 5 + 32 : NaN;
        const { min_temp, max_temp } = state.attributes;
        if (!Number.isFinite(temperature) || !Number.isFinite(min_temp) || !Number.isFinite(max_temp) ||
            temperature < min_temp || temperature > max_temp) throw new RangeError("Target temperature is outside the device range");
        if (this.#now() >= expiresAt) throw new RangeError("Climate command expired");
        await this.#request("services/climate/set_temperature",
            { entity_id: climate, hvac_mode: mode, temperature: Number(temperature.toFixed(2)) });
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
