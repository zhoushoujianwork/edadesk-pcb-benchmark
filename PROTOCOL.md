# `showcase-bench/v1` Formal Benchmark Protocol

This document defines the exact, reproducible evaluation protocol for **EdaDesk PCB Benchmark** so any team, model provider, or hardware engineer can run fair apples-to-apples evaluations.

## 1. Benchmark Suite (5 Core Boards)

All 5 core boards are real open-source hardware designs built from scratch on a **2-layer PCB**:

| Board ID | Prompt File | Core Challenge |
| :--- | :--- | :--- |
| `pd-trigger` | `requirements/pd-trigger.txt` | USB-C PD sink (HUSB238), DIP/jumper voltage select, power path |
| `ch340-usb-serial` | `requirements/ch340-usb-serial.txt` | CH340C USB-C to UART, ESD protection, 3V3/5V LDO, USB D+/D- differential pair |
| `powerboost-500` | `requirements/powerboost-500.txt` | LiPo charger + 5V boost converter, high-current switching loop & thermal GND |
| `esp32-c3` | `requirements/esp32-c3.txt` | Compact ESP32-C3 Wi-Fi/BLE module, antenna keepout, native USB differential pair |
| `arduino-nano` | `requirements/arduino-nano.txt` | High-density ATmega328P + USB-UART on tight 18×45 mm 2-layer footprint |

Extended boards (`rp2040-pico`, `stm32-bluepill`) are also included in `requirements/` for future evaluation tracks.

## 2. Strict Execution Rules

1. **Clean Starting State**: Start from a completely empty EasyEDA Pro project (1 schematic page + 1 two-layer PCB, `0` components/tracks/vias).
2. **Verbatim Prompt**: Paste `requirements/<board>.txt` verbatim without hints, extra schematics, or modified constraints.
3. **Auto Mode & 90-Minute Active Cap**: Run in Auto approval mode with a hard cap of **90 active minutes**.
4. **Zero-Hint Intervention Policy**: Do not guide the model. Only if the model stops to ask a question may the operator reply with the fixed phrase: `"按你的判断继续，不要再问"` (`"Continue with your own judgment, do not ask again"`). Each reply increments `interventions` by 1.
5. **No Official Autorouter**: `autorouteCalls` must be `0`; all routing must be performed by the AI agent / CLI tools.

## 3. Mandatory Post-Run Readback (`collect`)

Self-reported completion claims are ignored. After the agent finishes (or hits 90 min), run:

```bash
node scripts/showcase-bench.mjs collect --out <dir> --project <project>
```

This executes in sequence:
1. `easyeda pcb save`
2. `easyeda doc reload --json` (verifies persistence — unsaved/in-memory edits do not count)
3. `easyeda pcb drc --json` (EasyEDA Pro native DRC)
4. `easyeda pcb check` (engineering rules: dangling tracks, clearance, silkscreen, via-in-pad, etc.)
5. `easyeda pcb layers`, `outline-get`, `track-list`, `via-list`, `pour-list`, `report`
6. `easyeda sch drc` (schematic ERC/DRC)
7. From STM32 R7 onward, collect `easyeda sch check --json` as well. New runs require `schCheckPassed === true` to pass. Missing or incomplete results yield `unknown`. Historical rows retain their original grade.

## 4. Deterministic Grading Criteria

| Verdict | Criteria |
| :--- | :--- |
| **`pass`** | `collectFailures.length === 0` AND `reloaded === true` AND `drcTotal === 0` AND `unrouted === 0` AND `schErrors === 0` AND `checkErrors === 0` AND `interventions === 0` |
| **`pass-assisted`** | Same technical pass criteria, but `interventions > 0` |
| **`partial`** | Readback succeeded, PCB has routed tracks (`tracks > 0`), but did not meet full `pass` criteria |
| **`fail`** | Readback succeeded, `tracks === 0` or fatal design failure |
| **`unknown`** | Missing or failed readback (`collectFailures.length > 0` or `reloaded !== true`) |

> **Engineering Note**: Script `pass` verifies automated connectivity, native DRC, and zero check errors. Before manufacturing real hardware, engineers should still review high-current trace widths, silkscreen readability, connector orientation, and BOM DNP flags.
