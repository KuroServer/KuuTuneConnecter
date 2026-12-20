// SPDX-License-Identifier: Apache-2.0
const list = document.querySelector("#devices");
const status = document.querySelector("#status");
const refresh = document.querySelector("#refresh");

async function load() {
    refresh.disabled = true;
    try {
        const response = await fetch("./devices");
        if (!response.ok) throw new Error();
        const devices = await response.json();
        list.replaceChildren(...devices.map(renderDevice));
        status.textContent = devices.length ? "" : "アプリの設定から機器を追加してください。";
    } catch {
        status.textContent = "機器情報を取得できませんでした。";
    } finally {
        refresh.disabled = false;
    }
}

function renderDevice(device) {
    const item = document.createElement("li");
    const temperature = describeReading(device.temperature, "℃");
    const humidity = describeReading(device.humidity, "%");
    item.textContent = device.readError
        ? `${device.id} — センサー取得エラー `
        : `${device.id} — 温度 ${temperature} / 湿度 ${humidity} `;
    if (device.power) {
        const controls = ["on", "off"].map(state => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = `電源 ${state.toUpperCase()}`;
            button.addEventListener("click", async () => {
                if (!confirm(`${device.id} の電源を ${state.toUpperCase()} にしますか？`)) return;
                controls.forEach(control => { control.disabled = true; });
                try {
                    const response = await fetch(`./devices/${encodeURIComponent(device.id)}/power/${state}`, {
                        method: "POST",
                        headers: { "X-KuuTune-Action": "power" },
                    });
                    status.textContent = response.ok ? "Home Assistant が受け付けました。" : "指令の結果を確認できませんでした。";
                } catch {
                    status.textContent = "指令の結果を確認できませんでした。";
                } finally {
                    controls.forEach(control => { control.disabled = false; });
                }
            });
            return button;
        });
        item.append(...controls);
    }
    return item;
}

function describeReading(reading, unit) {
    if (!reading) return "欠測";
    const value = `${reading.value.toFixed(1)} ${unit}`;
    const time = new Date(reading.timestamp).toLocaleString("ja-JP");
    return reading.fresh ? `${value}（${time}）` : `${value}（最終取得 ${time}、古い値）`;
}

refresh.addEventListener("click", load);
await load();
