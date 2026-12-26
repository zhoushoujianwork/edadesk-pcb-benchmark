# EdaDesk PCB Benchmark (`showcase-bench/v1`)

> **Open-source, end-to-end AI PCB design benchmark** — evaluating AI models & coding agents on real 2-layer schematic + PCB layout + routing + native DRC verification inside **EasyEDA Pro** via the open-source [`easyeda-agent`](https://github.com/zhoushoujianwork/easyeda-agent) CLI & [**EdaDesk**](https://eda.daboluo.cc).
>
> **开源端到端 AI PCB 设计基准测试** — 在嘉立创 EDA 专业版（EasyEDA Pro）中，基于开源 [`easyeda-agent`](https://github.com/zhoushoujianwork/easyeda-agent) 与 [**EdaDesk**](https://eda.daboluo.cc)，对主流大模型与智能体进行从零到保存重载、原生 DRC 回读的统一实测。

[STM32F103C8T6 扩展板七轮复测](reports/stm32-bluepill-20261226.md) · 6 completed runs, 1 interrupted. Scored separately from the five-board leaderboard.

**Live Interactive Leaderboard / 在线交互榜单**: [https://eda.daboluo.cc/benchmark](https://eda.daboluo.cc/benchmark)

---

## Live Leaderboard (5 Core 2-Layer Boards · 0 Manual Routing)

| Rank | Model & Harness | Pass Rate | Avg Time | Total Tokens (In / Cache / Out) | Interventions | 0-Clearance Rate |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| **#1** | **Codex `gpt-6.3-astra` (`medium`)** | **5 / 5 (100%)** | **25.2 min** | **0.60M / 57.24M / 0.11M** | **0** | **5 / 5** |
| **#2** | **Antigravity · Gemini Neon (`high`)** | **4 / 5 (80%)** | 58.8 min | 5.53M / 232.77M / 1.25M | **0** | 4 / 5 |
| **#3** | **Codex `gpt-6.2-sol` (`medium`, 12-25)** | **2 / 5 (40%)** | 60.8 min | 2.09M / 286.99M / 0.40M | **0** | **5 / 5** |
| **#4** | **DeepSeek V4.1 Flash (`Pi`)** | **2 / 5 (40%)** | 54.4 min | 10.63M / 178.65M / 1.63M | 2 (Nano) | 4 / 5 |

### 5-Board Pass Matrix (`1.27.1-dev.1`)

| Board | Complexity | `gpt-6.3-astra` | `Gemini Neon (High)` | `gpt-6.2-sol` (12-25) | `DeepSeek V4.1 Flash` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **PD Trigger (HUSB238)** | Easy | **PASS · 13.1m** | PASS · 35.4m | PASS · 24.9m | PASS · 48.6m |
| **CH340 USB-to-Serial** | Easy | **PASS · 15.6m** | PASS · 51.7m | PASS · 38.0m | PASS · 66.9m |
| **PowerBoost 500** | Medium | **PASS · 29.8m** | PASS · 58.5m | PARTIAL (6 DRC) | PARTIAL (18 DRC) |
| **ESP32-C3 Native USB** | Hard | **PASS · 38.6m** | PASS · 58.4m | PARTIAL (13 DRC) | PARTIAL (45 DRC) |
| **Arduino Nano** | Very Hard | **PASS · 28.9m** | PARTIAL (95 DRC) | PARTIAL (118 DRC) | FAIL (0 tracks) |

---

## Full-Process Timelapse Animations (`gpt-6.3-astra`)

| Arduino Nano (28.9m · 1st Autonomous PASS · 744 tracks) | PowerBoost 500 (29.8m · PASS · 0 DRC) | PD Trigger (13.1m · Fastest PASS · 2 WARN) |
| :---: | :---: | :---: |
| ![Arduino Nano Timelapse](assets/arduino-nano-6.3-astra.gif) | ![PowerBoost 500 Timelapse](assets/powerboost-500-6.3-astra.gif) | ![PD Trigger Timelapse](assets/pd-trigger-6.3-astra.gif) |

---

## Repository Structure

```text
edadesk-pcb-benchmark/
├── README.md                 # Bilingual leaderboard & quick start
├── PROTOCOL.md               # Formal showcase-bench/v1 protocol & grading criteria
├── requirements/             # Exact verbatim prompts for 5 core + 2 extended boards
├── scripts/
│   └── showcase-bench.mjs    # Official collect / record / table CLI (Node 22+)
├── results/
│   └── runs.jsonl            # Append-only verified run records
├── reports/                  # Deep-dive model benchmark reports
└── assets/                   # Full-process timelapse GIFs & board renders
```

---

## Quick Start: Reproduce or Submit a Run

1. Install [EdaDesk](https://eda.daboluo.cc) (or [`easyeda-agent`](https://github.com/zhoushoujianwork/easyeda-agent) CLI + EasyEDA Pro connector).
2. Create an empty 2-layer project (`0` schematic components, `0` PCB components).
3. Paste the exact verbatim prompt from `requirements/<board>.txt` in Auto mode with a 90-minute active cap. See [PROTOCOL.md](PROTOCOL.md) for strict rules (no autorouter, fixed intervention reply, mandatory save → reload → native DRC readback).
4. Collect & grade readback evidence:
   ```bash
   node scripts/showcase-bench.mjs collect --out ./readback --project <project-name>
   node scripts/showcase-bench.mjs table --file results/runs.jsonl
   ```
5. Open a PR appending your verified row(s) to `results/runs.jsonl` along with readback artifacts to appear on the community leaderboard.

## License

MIT — see [LICENSE](LICENSE).
