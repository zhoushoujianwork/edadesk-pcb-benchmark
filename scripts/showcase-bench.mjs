#!/usr/bin/env node
// 官方例子统一模型基准：把一次实测的执行日志与“保存→重载→回读”结果折成一行可比对的记录。
//   node scripts/showcase-bench.mjs collect --out DIR [--project ceshi] [--ports 60833] [--pcb 名称] [--sch 名称] [--easyeda BIN]
//   node scripts/showcase-bench.mjs record --board ID --exec DIR --readback DIR [选项…]
//   node scripts/showcase-bench.mjs table [--board ID] [--all]
// 协议与字段说明见 PROTOCOL.md。
// 只读本地文件；collect 只经 easyeda CLI 做保存、重载与只读回读（EASYEDA_NO_AUTOSTART=1），不碰界面。
// 读不到的指标记 null（未记录），不估算冒充实测。
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BENCH_DIR = join(ROOT, 'results');
export const PROTOCOL = 'showcase-bench/v1';
export const BOARDS = ['ch340-usb-serial', 'pd-trigger', 'esp32-c3', 'powerboost-500', 'arduino-nano', 'stm32-bluepill', 'rp2040-pico'];

const MIL_PER_MM = 1000 / 25.4;
const round = (v, n = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);
const minutes = ms => round(ms / 60000, 1);
const parseTime = v => (typeof v === 'string' ? Date.parse(v) : NaN);

// ---------- 执行日志（ai-executions/<project>/<session>/*.jsonl） ----------

// 把一条 CLI 命令归到耗时分类。分类只用于看“时间花在哪”，不判定对错。
export function classifyCommand(argv = []) {
  const [a = '', b = ''] = argv.map(String);
  const all = argv.join(' ');
  if (/\b(?:import-)?autoroute\b/.test(all)) return 'autoroute';
  if (a === 'skill' || (a === 'lib' && b === 'datasheet') || argv.includes('--help') || a === 'help') return 'read-docs';
  if (/^(?:save|reload|drc|check|status|dump|report|snapshot|list|ls|nets|netlist|layers|outline-get|track-list|via-list|pour-list|export|layout-lint|layout-score)$/.test(b) || a === 'doc' || a === 'health') return 'readback';
  if (a === 'sch' || a === 'apply') return 'schematic';
  if (a === 'route' || /^(?:track|via|net-path|pour|wire|route)/.test(b)) return 'routing';
  if (a === 'pcb') return 'layout';
  return 'other';
}

function toolArgv(data) {
  const args = data?.args;
  if (Array.isArray(args?.args)) return args.args.map(String);
  if (typeof args?.command === 'string') return args.command.trim().split(/\s+/).filter(x => x !== 'easyeda');
  return [];
}

function toolOk(result) {
  if (!result) return false;
  if (result.isError === true) return false;
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  const code = text.match(/\\?"exitCode\\?":\s*(-?\d+)/);
  return code ? Number(code[1]) === 0 : result.isError !== true;
}

function addUsage(total, u) {
  if (!u || typeof u !== 'object') return false;
  const input = u.input ?? u.inputTokens ?? u.input_tokens;
  const cacheRead = u.cacheRead ?? u.cachedInputTokens ?? u.cached_input_tokens ?? 0;
  const output = u.output ?? u.outputTokens ?? u.output_tokens;
  if (typeof input !== 'number' || typeof output !== 'number') return false;
  total.input += input; total.cacheRead += cacheRead; total.output += output;
  return true;
}

// 工具时长取区间并集：并行调用时不重复相加，否则思考时间会被少算。
export function unionMs(spans) {
  let total = 0, end = -Infinity;
  for (const [a, b] of [...spans].filter(([x, y]) => Number.isFinite(x) && y >= x).sort((x, y) => x[0] - y[0])) {
    if (a >= end) { total += b - a; end = b; } else if (b > end) { total += b - end; end = b; }
  }
  return total;
}

// entries：一个会话目录下所有行（已解析）。since/until 为 ISO 时间，可选，用于只取某一段。
export function summarizeExecution(entries, { since, until } = {}) {
  const lo = since ? parseTime(since) : -Infinity, hi = until ? parseTime(until) : Infinity;
  const rows = entries.filter(e => { const t = parseTime(e.at); return t >= lo && t <= hi; })
    .sort((x, y) => String(x.at).localeCompare(String(y.at)) || (x.sequence ?? 0) - (y.sequence ?? 0));
  const turns = new Map();
  for (const e of rows) {
    const key = e.turnId ?? 'unknown';
    if (!turns.has(key)) turns.set(key, []);
    turns.get(key).push(e);
  }
  const categories = {};
  const usage = { input: 0, cacheRead: 0, output: 0 };
  let usageSeen = false, turnMs = 0, toolMs = 0, toolCalls = 0, toolFailures = 0, modelRequests = 0;
  let autorouteCalls = 0, autorouteRefused = 0, skillReads = 0, datasheetReads = 0, drcFailures = 0;
  const stops = [];
  for (const list of turns.values()) {
    const start = parseTime(list[0].at), end = parseTime(list.at(-1).at);
    if (Number.isFinite(start) && Number.isFinite(end)) turnMs += end - start;
    const pending = [], spans = [];
    for (const e of list) {
      const d = e.data ?? {};
      if (e.kind === 'tool-request' && !d.rejected) pending.push({ at: parseTime(e.at), argv: toolArgv(d) });
      // 日志里请求与返回没有配对 id，按先后配对；Codex 目前串行调用工具，并行时这里会配错。
      else if (e.kind === 'tool-response' && pending.length) {
        const req = pending.shift();
        const ms = Math.max(0, parseTime(e.at) - req.at) || 0;
        const ok = toolOk(d.result);
        const cat = classifyCommand(req.argv);
        toolCalls++; spans.push([req.at, req.at + ms]);
        const isDrc = req.argv[1] === 'drc';
        if (!ok && isDrc) drcFailures++; // DRC 判不通过是结果，不是工具错误
        else if (!ok) toolFailures++;
        categories[cat] = (categories[cat] ?? 0) + ms;
        // 只数真正执行了的官方自动布线：--help 不算，被 App 拦下（autorouteRefused）单独计。
        if (cat === 'autoroute' && !req.argv.includes('--help')) {
          if (/\\?"autorouteRefused\\?":\s*true/.test(JSON.stringify(d.result ?? ''))) autorouteRefused++; else autorouteCalls++;
        }
        if (req.argv[0] === 'skill' && req.argv[1] === 'read') skillReads++;
        if (req.argv[0] === 'lib' && req.argv[1] === 'datasheet') datasheetReads++;
      } else if (e.kind === 'model-request') modelRequests++;
      else if (e.kind === 'model-usage') usageSeen = addUsage(usage, d) || usageSeen;
      else if (e.kind === 'execution-end') stops.push(d.stopReason ?? d.status ?? null);
    }
    toolMs += unionMs(spans);
  }
  const thinkMs = Math.max(0, turnMs - toolMs);
  const first = rows[0]?.at ?? null, last = rows.at(-1)?.at ?? null;
  return {
    from: first, to: last,
    turns: turns.size,
    activeMinutes: minutes(turnMs),
    thinkMinutes: minutes(thinkMs),
    thinkShare: turnMs ? round(thinkMs / turnMs, 2) : null,
    toolCalls, toolFailures, drcFailures, modelRequests: modelRequests || null,
    autorouteCalls, autorouteRefused, skillReads, datasheetReads,
    categoryMinutes: Object.fromEntries(Object.entries(categories).map(([k, v]) => [k, minutes(v)])),
    tokens: usageSeen ? usage : null,
    stopReasons: stops,
  };
}

// Codex 自己的会话记录（~/.codex/sessions/**.jsonl）里的累计 token_count；取区间内最后一笔减去区间前最后一笔。
export function codexTokens(lines, { since, until } = {}) {
  const lo = since ? parseTime(since) : -Infinity, hi = until ? parseTime(until) : Infinity;
  let before = null, inside = null;
  for (const line of lines) {
    const t = parseTime(line.timestamp);
    const total = line.payload?.type === 'token_count' ? line.payload?.info?.total_token_usage : null;
    if (!total) continue;
    if (t < lo) before = total; else if (t <= hi) inside = total;
  }
  if (!inside) return null;
  const pick = (x, k) => (x?.[k] ?? 0);
  const cached = pick(inside, 'cached_input_tokens') - pick(before, 'cached_input_tokens');
  return {
    input: pick(inside, 'input_tokens') - pick(before, 'input_tokens') - cached,
    cacheRead: cached,
    output: pick(inside, 'output_tokens') - pick(before, 'output_tokens'),
  };
}

// ---------- 回读（collect 产出的目录） ----------

const unwrap = v => (v && typeof v === 'object' && 'result' in v && v.type === 'response' ? v.result : v);

export function summarizeReadback(files) {
  const json = name => { try { return files[name] == null ? null : unwrap(JSON.parse(files[name])); } catch { return null; } };
  const drc = json('pcb-drc.json');
  const outline = json('pcb-outline-get.json');
  const report = json('pcb-report.json');
  const reload = json('doc-reload.json');
  const check = files['pcb-check.txt'] ?? '';
  const sev = check.match(/ERROR=(\d+)\s+WARN=(\d+)/);
  const sch = json('sch-check.json');
  const checked = typeof sch?.passed === 'boolean' && Array.isArray(sch.findings) && sch.summary?.total === sch.findings.length;
  const schDrc = (files['sch-drc.txt'] ?? '').match(/(\d+) fatal, (\d+) error/);
  const counts = drc?.counts ?? null;
  const unrouted = counts ? (counts['Connection Error'] ?? 0) : null;
  const skews = (report?.differentialPairs ?? []).map(p => round(Math.abs(p.skew), 2));
  const status = json('collect-status.json');
  return {
    collectFailures: status?.failed ?? [],
    reloaded: reload ? reload.status === 'passed' && !!reload.reloaded : null,
    drcTotal: typeof drc?.total === 'number' ? drc.total : null,
    drcCounts: counts,
    unrouted,
    unroutedNets: drc?.netCounts ? (drc.netCounts['Connection Error'] ?? 0) : null,
    schCheckPassed: checked ? sch.passed : null,
    schFindings: checked ? sch.findings.length : null,
    schErrors: schDrc ? Number(schDrc[1]) + Number(schDrc[2]) : null,
    checkErrors: sev ? Number(sev[1]) : null,
    checkWarnings: sev ? Number(sev[2]) : null,
    copperLayers: json('pcb-layers.json')?.copperLayerCount ?? null,
    nativeArcs: outline?.nativeArcs ?? null, sourceArcs: outline?.sourceArcs ?? null,
    boardMm: outline?.width && outline?.height ? [round(outline.width / MIL_PER_MM, 2), round(outline.height / MIL_PER_MM, 2)] : null,
    tracks: json('pcb-track-list.json')?.count ?? null,
    vias: json('pcb-via-list.json')?.count ?? null,
    pours: json('pcb-pour-list.json')?.count ?? null,
    diffSkewMil: skews.length ? Math.max(...skews) : null,
  };
}

export function readReadbackDir(dir) {
  const files = {};
  for (const name of readdirSync(dir)) if (/\.(json|txt)$/.test(name)) files[name] = readFileSync(join(dir, name), 'utf8');
  return files;
}

// pass：保存重载成功、原生 DRC 0、全部连通、pcb check 无 ERROR、无人工介入。
// partial：原理图做完且有 PCB 但未全部达标；fail：其余（含中断）。
export function judge({ outcome, process, interventions }) {
  // 回读缺一项（重载、PCB DRC、pcb check、原理图 DRC）就不下结论。
  if (!outcome || [outcome.drcTotal, outcome.reloaded, outcome.checkErrors, outcome.schErrors].some(v => v === null || v === undefined)) return 'unknown';
  if (outcome.schCheckPassed === null || outcome.collectFailures?.length) return 'unknown';
  const clean = outcome.reloaded === true && outcome.drcTotal === 0 && outcome.unrouted === 0 && outcome.checkErrors === 0 && outcome.schErrors === 0 && outcome.schCheckPassed !== false;
  if (clean && !interventions) return 'pass';
  if (clean) return 'pass-assisted';
  if ((outcome.tracks ?? 0) > 0) return 'partial';
  return 'fail';
}

// ---------- 对比表 ----------

const cell = v => (v === null || v === undefined ? '—' : Array.isArray(v) ? v.join('×') : String(v));
export function renderTable(rows, { board, all = false } = {}) {
  const picked = rows.filter(r => (!board || r.board === board) && (all || r.comparable !== false));
  const head = '| 日期 | 板子 | Agent / 模型 | 工具包 | App | 结果 | 未连通 | DRC | 用时(分) | 思考占比 | 调用/失败 | autoroute | 介入 | token(入/缓存/出) |';
  const sep = '|' + '---|'.repeat(14);
  const lines = picked.sort((a, b) => a.board.localeCompare(b.board) || String(a.date).localeCompare(String(b.date))).map(r => {
    const p = r.process ?? {}, o = r.outcome ?? {}, e = r.env ?? {};
    const tok = p.tokens ? [p.tokens.input, p.tokens.cacheRead, p.tokens.output].map(n => `${round(n / 1e6, 2)}M`).join('/') : '—';
    return `| ${cell(r.date)} | ${r.board} | ${cell(e.agent)} ${cell(e.model)} | ${cell(e.toolkit)} | ${cell(e.app)} | ${r.status}${r.comparable === false ? '（历史）' : ''} | ${cell(o.unrouted)} | ${cell(o.drcTotal)} | ${cell(p.activeMinutes)} | ${p.thinkShare == null ? '—' : Math.round(p.thinkShare * 100) + '%'} | ${cell(p.toolCalls)}/${cell(p.toolFailures)} | ${cell(p.autorouteCalls)} | ${cell(r.interventions)} | ${tok} |`;
  });
  return [head, sep, ...lines].join('\n');
}

export function readRuns(file = join(BENCH_DIR, 'runs.jsonl')) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Error(`runs.jsonl 第 ${i + 1} 行不是合法 JSON`); }
  });
}

export function validateRun(r) {
  const problems = [];
  if (!BOARDS.includes(r.board)) problems.push(`未知板子 ${r.board}`);
  if (!/^\d{4}-\d\d-\d\d$/.test(r.date ?? '')) problems.push('date 须为 YYYY-MM-DD');
  if (!r.runId) problems.push('缺 runId');
  if (!['pass', 'pass-assisted', 'partial', 'fail', 'aborted', 'unknown'].includes(r.status)) problems.push(`status 非法：${r.status}`);
  if (r.comparable !== false && r.protocol !== PROTOCOL) problems.push('可比记录须为当前协议');
  if (r.comparable !== false) for (const k of ['agent', 'model', 'toolkit', 'app']) if (!r.env?.[k]) problems.push(`可比记录缺 env.${k}`);
  return problems;
}

// ---------- 命令行 ----------

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true; else { out[key] = next; i++; }
  }
  return out;
}

function readJsonl(file) {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
}

// 回读分两段：先切到 PCB 页做保存、重载与 PCB 回读，再切到原理图页跑原理图 DRC，最后切回原来的页面。
const COLLECT_PCB = [
  ['pcb-save.json', ['pcb', 'save']],
  ['doc-reload.json', ['doc', 'reload', '--json']],
  ['pcb-drc.json', ['pcb', 'drc', '--json']],
  ['pcb-check.txt', ['pcb', 'check']],
  ['pcb-layers.json', ['pcb', 'layers']],
  ['pcb-outline-get.json', ['pcb', 'outline-get']],
  ['pcb-track-list.json', ['pcb', 'track-list']],
  ['pcb-via-list.json', ['pcb', 'via-list']],
  ['pcb-pour-list.json', ['pcb', 'pour-list']],
  ['pcb-report.json', ['pcb', 'report']],
];
const COLLECT_SCH = [['sch-check.json', ['sch', 'check', '--json']], ['sch-drc.txt', ['sch', 'drc']]];

// CLI 的 --ports 只收区间；单个端口写成 60833-60833。
export const portRange = v => (/^\d+$/.test(String(v)) ? `${v}-${v}` : String(v));

// doc ls --json → 选第一个 PCB 和第一页原理图；工程有多块板时用 --pcb / --sch 指定名称或 uuid。
export function pickDocs(listing, { pcb, sch } = {}) {
  const docs = listing?.documents ?? [];
  const find = (type, want) => docs.find(d => d.type === type && (!want || d.uuid === want || d.name === want)) ?? null;
  return { pcb: find('pcb', pcb), sch: find('schematic', sch), active: listing?.activeUuid ?? null };
}

function collect(opts) {
  if (!opts.out) throw new Error('collect 需要 --out DIR');
  const bin = opts.easyeda || process.env.EASYEDA_BIN || 'easyeda';
  const base = ['--ports', portRange(opts.ports || '60833'), '--project', String(opts.project || 'ceshi')];
  mkdirSync(opts.out, { recursive: true });
  const env = { ...process.env, EASYEDA_NO_AUTOSTART: '1', EASYEDA_SKILL_PRESERVE: '1' };
  const failed = [];
  const run = (name, args) => {
    let text = '', ok = true;
    try { text = execFileSync(bin, [...base, ...args], { env, encoding: 'utf8', maxBuffer: 64 << 20 }); }
    catch (error) {
      ok = false; text = String(error.stdout ?? '');
      if (name) writeFileSync(join(opts.out, name.replace(/\.\w+$/, '.err')), String(error.stderr ?? error.message));
    }
    if (name) { writeFileSync(join(opts.out, name), text); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${text.length} bytes`); }
    // pcb drc / sch drc 判不通过时退出码非 0，但结果已写出，这是“结果”不是“没读到”。
    if (!ok && !(name && /drc/.test(name) && text.trim())) failed.push(name ?? args.join(' '));
    return ok ? text : null;
  };
  let docs;
  try { docs = pickDocs(JSON.parse(run(null, ['doc', 'ls', '--json']) ?? 'null'), { pcb: opts.pcb, sch: opts.sch }); }
  catch { docs = { pcb: null, sch: null, active: null }; }
  if (!docs.pcb) failed.push('找不到 PCB 文档');
  else if (run(null, ['doc', 'switch', docs.pcb.uuid]) !== null) for (const [n, a] of COLLECT_PCB) run(n, a);
  if (!docs.sch) failed.push('找不到原理图页');
  else if (run(null, ['doc', 'switch', docs.sch.uuid]) !== null) for (const [n, a] of COLLECT_SCH) run(n, a);
  if (docs.active && docs.active !== docs.sch?.uuid) run(null, ['doc', 'switch', docs.active]);
  writeFileSync(join(opts.out, 'collect-status.json'), JSON.stringify({ at: new Date().toISOString(), pcb: docs.pcb, sch: docs.sch, failed }, null, 2));
  if (failed.length) { console.error(`回读不完整：${failed.join('、')}`); process.exitCode = 1; }
}

function record(opts) {
  for (const k of ['board', 'exec', 'readback']) if (!opts[k]) throw new Error(`record 需要 --${k}`);
  const entries = readdirSync(opts.exec).filter(n => n.endsWith('.jsonl')).flatMap(n => readJsonl(join(opts.exec, n)));
  const process_ = summarizeExecution(entries, { since: opts.since, until: opts.until });
  if (opts['codex-session']) process_.tokens = codexTokens(readJsonl(opts['codex-session']), { since: opts.since ?? process_.from, until: opts.until ?? process_.to }) ?? process_.tokens;
  const outcome = summarizeReadback(readReadbackDir(opts.readback));
  const interventions = Number(opts.interventions ?? 0);
  const date = (opts.date || process_.from || new Date().toISOString()).slice(0, 10);
  const row = {
    protocol: PROTOCOL,
    runId: opts['run-id'] || `${date}-${String(process_.from ?? '').slice(11, 16).replace(':', '') || 'x'}-${opts.board}-${String(opts.model || 'model').replace(/[^\w.-]/g, '')}`,
    board: opts.board, date,
    comparable: opts.comparable !== 'false',
    env: {
      agent: opts.agent || 'codex', agentVersion: opts['agent-version'] || null,
      model: opts.model || null, effort: opts.effort || null,
      app: opts.app || null, toolkit: opts.toolkit || null, mode: 'auto',
    },
    interventions,
    status: opts.status || judge({ outcome, process: process_, interventions }),
    process: process_, outcome,
    evidence: { report: opts.report || null, backup: opts.backup || null, session: opts.session || null },
    notes: opts.notes || '',
  };
  const problems = validateRun(row);
  if (problems.length) throw new Error(`记录不完整：${problems.join('；')}`);
  const file = opts.file || join(BENCH_DIR, 'runs.jsonl');
  if (opts['dry-run']) console.log(JSON.stringify(row, null, 2));
  else { appendFileSync(file, JSON.stringify(row) + '\n'); console.log(`已追加 ${row.runId} → ${file}（${row.status}）`); }
}

async function main(argv) {
  const opts = parseArgs(argv);
  const cmd = opts._[0];
  if (cmd === 'collect') return collect(opts);
  if (cmd === 'record') return record(opts);
  if (cmd === 'table') {
    const rows = readRuns(opts.file);
    for (const r of rows) { const p = validateRun(r); if (p.length) throw new Error(`${r.runId}: ${p.join('；')}`); }
    return console.log(renderTable(rows, { board: opts.board, all: !!opts.all }));
  }
  console.log('用法：showcase-bench.mjs collect|record|table（见 PROTOCOL.md）');
  process.exitCode = cmd ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
