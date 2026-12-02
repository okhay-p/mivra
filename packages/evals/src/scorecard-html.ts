import { counts, key, provenanceLine, ROWS } from "./report.js";
import type { MatrixReport, Scorecard, TrialResult, TurnRecord } from "./types.js";

/**
 * The HTML scorecard (`--html`, issue #171): the model matrix and a per-case drill-down that puts each model's trials
 * side by side. One self-contained file with no scripts and no external requests, so it opens from disk, in PlanHub or
 * attached to a review. Everything from a run (replies, tool inputs, documents, judge evidence, errors) is untrusted,
 * so every string goes through `escapeHtml`, and the page's CSP forbids scripts as a second line of defence.
 */

/** Escapes text for HTML content and double- or single-quoted attributes. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Longest text shown in one block; a longer one is cut, with a note, so a runaway reply can't bloat the page. */
const MAX_BLOCK = 20_000;
const clip = (text: string) => (text.length > MAX_BLOCK ? `${text.slice(0, MAX_BLOCK)}\n… (${(text.length - MAX_BLOCK).toLocaleString("en-US")} more characters cut)` : text);
const pre = (text: string, cls = "") => `<pre${cls ? ` class="${cls}"` : ""}>${escapeHtml(clip(text))}</pre>`;
const json = (value: unknown) => {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    text = String(value);
  }
  return pre(text, "json");
};
const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(3)}`;
const badge = (text: string, tone: "pass" | "fail" | "muted" | "warn") => `<span class="badge ${tone}">${escapeHtml(text)}</span>`;
const section = (title: string, body: string, open = false) => (body ? `<details class="section"${open ? " open" : ""}><summary>${escapeHtml(title)}</summary>${body}</details>` : "");

type Outcome = "pass" | "fail" | "skipped" | "invalid" | "none";

/** What a model's trials of one case add up to: any counted failure fails it. */
function outcome(trials: TrialResult[]): Outcome {
  if (!trials.length) return "none";
  const ran = trials.filter(counts);
  if (ran.length) return ran.every((t) => t.pass) ? "pass" : "fail";
  return trials.some((t) => t.status === "invalid") ? "invalid" : "skipped";
}

const OUTCOME_BADGE: Record<Outcome, string> = {
  pass: badge("pass", "pass"),
  fail: badge("fail", "fail"),
  skipped: badge("skipped", "muted"),
  invalid: badge("invalid", "warn"),
  none: badge("not run", "muted"),
};

function trialBadge(t: TrialResult): string {
  if (t.status === "skipped") return badge("skipped", "muted");
  if (t.status === "invalid") return badge("invalid", "warn");
  if (t.status === "failed") return badge("run failed", "fail");
  return t.pass ? badge("pass", "pass") : badge("fail", "fail");
}

/** The matrix: one column per model and effort, the best value of each comparable row marked. */
function matrix(report: MatrixReport): string {
  const cards = report.scorecards;
  const head = `<tr><th scope="col">Metric</th>${cards.map((s) => `<th scope="col">${escapeHtml(key(s.model, s.effort))}</th>`).join("")}</tr>`;
  const rows = ROWS.map((r) => {
    const values = cards.map((s) => r.value?.(s) ?? null);
    const known = values.filter((v): v is number => v !== null);
    const best = r.better && cards.length > 1 && known.length > 1 && new Set(known).size > 1 ? (r.better === "higher" ? Math.max(...known) : Math.min(...known)) : undefined;
    const indent = r.label.startsWith("  ");
    const cells = cards.map((s, i) => `<td${best !== undefined && values[i] === best ? ' class="best"' : ""}>${escapeHtml(r.cell(s))}</td>`).join("");
    return `<tr${indent ? ' class="sub"' : ""}><th scope="row">${escapeHtml(r.label.trim())}</th>${cells}</tr>`;
  });
  return `<div class="scroll"><table class="matrix"><thead>${head}</thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function provenance(report: MatrixReport): string {
  const p = report.provenance;
  const items: Array<[string, string]> = [
    ["Harness", p.gitSha],
    ["Run at", p.timestamp],
    ["Tier", String(p.tier)],
    ["Cases × trials", `${p.caseIds.length} × ${p.trialsPerCase}`],
    ["Budget", p.maxBudgetUsd === null ? "none" : usd(p.maxBudgetUsd)],
  ];
  if (p.budgetExhausted) items.push(["Stopped", p.budgetStopReason ?? "budget spent; later trials skipped"]);
  if (p.judge) {
    items.push(["Judge", `${p.judge.model}${p.judge.versions.length ? ` (${p.judge.versions.join(", ")})` : ""}`]);
    if (p.judge.rejudged) items.push(["Re-judged", `${p.judge.rejudged.at} from ${p.judge.rejudged.from} with harness ${p.judge.rejudged.gitSha}`]);
  }
  if (p.simModel) items.push(["Learner simulator", p.simModel]);
  return `<dl class="prov">${items.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>`;
}

function checks(t: TrialResult): string {
  if (!t.checks.length) return "";
  const sorted = [...t.checks].sort((a, b) => Number(a.pass) - Number(b.pass));
  const items = sorted.map((c) => `<li class="${c.pass ? "ok" : "bad"}"><span class="mark">${c.pass ? "✓" : "✗"}</span> <code>${escapeHtml(c.type)}</code> ${escapeHtml(c.detail)}</li>`);
  const failed = t.checks.filter((c) => !c.pass).length;
  return section(`Deterministic checks (${t.checks.length - failed}/${t.checks.length} passed)`, `<ul class="checks">${items.join("")}</ul>`, failed > 0);
}

function judge(t: TrialResult): string {
  const j = t.judge;
  if (!j) return "";
  const head = `<p class="meta">${escapeHtml(j.judgeModel)}${j.judgeModelVersion ? ` (${escapeHtml(j.judgeModelVersion)})` : ""} · ${escapeHtml(j.status)} · rubric ${escapeHtml(j.rubricHash.slice(0, 12))} · ${usd(j.usage.costUsd)}</p>`;
  if (j.status !== "judged") return section(`Judge ${j.status}`, `${head}${j.error ? pre(j.error, "error") : ""}`, j.status === "failed");
  const passed = j.verdicts.filter((v) => v.pass).length;
  const rows = j.verdicts.map((v) => `<tr class="${v.pass ? "ok" : "bad"}"><td>${v.pass ? "✓" : "✗"}</td><td><code>${escapeHtml(v.id)}</code></td><td>${escapeHtml(v.weight)}</td><td>${escapeHtml(v.evidence)}</td></tr>`);
  return section(`Judge evidence (${passed}/${j.verdicts.length})`, `${head}<table class="small"><thead><tr><th></th><th>Criterion</th><th>Weight</th><th>Evidence</th></tr></thead><tbody>${rows.join("")}</tbody></table>`, passed < j.verdicts.length);
}

function toolCalls(t: TrialResult): string {
  if (!t.toolCalls.length) return "";
  const rows = t.toolCalls.map((c) => {
    const errors = c.errors?.length ? `<ul class="errors">${c.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : "";
    return `<tr class="${c.valid ? "" : "bad"}"><td>${c.turn ?? ""}</td><td>${c.step}</td><td><code>${escapeHtml(c.toolName)}</code>${c.retry ? " (retry)" : ""}${c.mathViolation ? " (LaTeX rule)" : ""}</td><td>${c.valid ? "✓" : "✗"}${errors}</td><td><details><summary>input</summary>${json(c.input)}</details></td></tr>`;
  });
  const invalid = t.toolCalls.some((c) => !c.valid);
  return section(`Tool calls (${t.toolCalls.length})`, `<table class="small"><thead><tr><th>Turn</th><th>Step</th><th>Tool</th><th>Valid</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>`, invalid);
}

function dbDiff(t: TrialResult): string {
  const d = t.db;
  const changed = Object.entries(d.counts).filter(([, n]) => n !== 0);
  const parts: string[] = [];
  if (changed.length) parts.push(`<p class="meta">${changed.map(([table, n]) => `${escapeHtml(table)} ${n > 0 ? "+" : ""}${n}`).join(" · ")}</p>`);
  if (d.memories.length) parts.push(`<h5>Memories</h5><ul>${d.memories.map((m) => `<li><code>${escapeHtml(m.kind)}</code> ${escapeHtml(m.text)}${m.concept ? ` <span class="meta">[${escapeHtml(m.concept)}]</span>` : ""} <span class="meta">${escapeHtml(m.status)}${m.replacesId ? `, replaces ${escapeHtml(m.replacesId)}` : ""}</span></li>`).join("")}</ul>`);
  if (d.conceptEdges.length) parts.push(`<h5>Concept edges</h5><ul>${d.conceptEdges.map((e) => `<li>${escapeHtml(e.from)} → ${escapeHtml(e.to)} <span class="meta">${escapeHtml(e.kind)}, ${escapeHtml(e.status)}</span></li>`).join("")}</ul>`);
  if (d.concepts.length) parts.push(`<h5>New concepts</h5><p>${d.concepts.map((c) => escapeHtml(c.name)).join(", ")}</p>`);
  if (t.citations.emitted.length) parts.push(`<h5>Citations</h5><p class="meta">${t.citations.verified.length}/${t.citations.emitted.length} verified: ${t.citations.emitted.map((c) => `<code class="${t.citations.verified.includes(c) ? "" : "bad"}">${escapeHtml(c)}</code>`).join(" ")}</p>`);
  return section("Database diff", parts.join(""));
}

function attempts(list: TrialResult["attempts"]): string {
  if (!list?.length) return "";
  return `<ul class="attempts">${list.map((a) => `<li class="${a.correct === false ? "bad" : a.correct ? "ok" : ""}"><code>${escapeHtml(a.kind)}</code> ${escapeHtml(a.prompt)} → <strong>${escapeHtml(a.answer)}</strong> <span class="meta">(${escapeHtml(a.policy)}, ${a.correct === null ? "ungraded" : a.correct ? "right" : "wrong"})</span></li>`).join("")}</ul>`;
}

function turns(t: TrialResult): string {
  if (!t.turns?.length) return "";
  const items = t.turns.map((turn: TurnRecord) => {
    const head = `Turn ${turn.index + 1} · ${turn.kind} · session ${turn.session} · ${turn.status} · ${turn.latencyMs} ms`;
    const body = [
      turn.learnerMessage !== undefined ? `<div class="msg learner"><span class="who">Learner</span>${pre(turn.learnerMessage)}</div>` : "",
      turn.lessonTopic ? `<p class="meta">Lesson: ${escapeHtml(turn.lessonTopic)}</p>` : "",
      attempts(turn.attempts),
      turn.error ? pre(turn.error, "error") : "",
      `<div class="msg tutor"><span class="who">Tutor</span>${pre(turn.reply)}</div>`,
      turn.openCheckIds.length ? `<p class="meta">Open checks at the end: ${turn.openCheckIds.map(escapeHtml).join(", ")}</p>` : "",
    ].join("");
    return `<details class="turn"${turn.status !== "completed" ? " open" : ""}><summary>${escapeHtml(head)}</summary>${body}</details>`;
  });
  return section(`Turns (${t.turns.length})`, items.join(""), true);
}

function simulator(t: TrialResult): string {
  const s = t.simulator;
  if (!s) return "";
  const errors = s.protocolErrors.length ? `<ul class="errors">${s.protocolErrors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : "";
  return section(`Learner simulator (${s.protocolErrors.length} protocol errors)`, `<p class="meta">${escapeHtml(s.model)} · ${s.calls} calls · ${usd(s.usage.costUsd)}</p>${errors}`, s.protocolErrors.length > 0);
}

/** A turn's model calls in order: each one's text and its tool calls as sent. */
function steps(list: NonNullable<TrialResult["transcript"]>["steps"]): string {
  return list
    .map((s, i) => {
      const calls = s.toolCalls.map((c) => `<details class="call"><summary><code>${escapeHtml(c.toolName)}</code> ${c.valid ? "✓" : "✗ invalid"}</summary>${json(c.input)}</details>`).join("");
      return s.text || calls ? `<div class="step"><span class="who">Step ${i + 1}</span>${s.text ? pre(s.text) : ""}${calls}</div>` : "";
    })
    .join("");
}

function transcript(t: TrialResult): string {
  const tr = t.transcript;
  if (!tr) return section("Reply", `${pre(t.reply)}${t.rawReply !== t.reply ? `<h5>Raw reply (before citation verification)</h5>${pre(t.rawReply)}` : ""}`, !t.pass);
  const parts: string[] = [];
  if (tr.learnerGoal) parts.push(`<p class="meta">Learner goal: ${escapeHtml(tr.learnerGoal)}</p>`);
  if (tr.course) parts.push(`<p class="meta">Course goal: ${escapeHtml(tr.course.goal)}</p>`);
  if (tr.memories.length) parts.push(`<h5>Saved memories</h5><ul>${tr.memories.map((m) => `<li><code>${escapeHtml(m.kind)}</code> ${escapeHtml(m.text)}</li>`).join("")}</ul>`);
  for (const d of tr.documents) parts.push(`<details class="doc"><summary>Document (untrusted): ${escapeHtml(d.name)}</summary>${d.pages.map((p, i) => `<h5>Page ${i + 1}</h5>${pre(p)}`).join("")}</details>`);
  for (const m of tr.history) parts.push(`<div class="msg ${m.role === "user" ? "learner" : "tutor"} past"><span class="who">${m.role === "user" ? "Learner" : "Tutor"} (earlier)</span>${pre(m.text)}</div>`);
  if (!tr.turns?.length) {
    parts.push(`<div class="msg learner"><span class="who">Learner</span>${pre(tr.learnerMessage)}</div>`);
    parts.push(steps(tr.steps));
  } else {
    // A simulated trial: every turn's model steps in order, so text the final reply dropped (a spoiler written before
    // a tool call, say) is still on the page.
    tr.turns.forEach((turn, i) => {
      const body = [
        turn.learnerMessage !== undefined ? `<div class="msg learner"><span class="who">Learner</span>${pre(turn.learnerMessage)}</div>` : "",
        turn.lessonTopic ? `<p class="meta">Lesson: ${escapeHtml(turn.lessonTopic)}</p>` : "",
        attempts(turn.attempts),
        steps(turn.steps),
        `<div class="msg tutor"><span class="who">Reply</span>${pre(turn.reply)}</div>`,
      ].join("");
      parts.push(`<details class="turn"><summary>${escapeHtml(`Turn ${i + 1} · ${turn.kind} · session ${turn.session} · ${turn.steps.length} steps`)}</summary>${body}</details>`);
    });
  }
  parts.push(`<div class="msg tutor"><span class="who">Reply as stored</span>${pre(t.reply)}</div>`);
  if (t.rawReply !== t.reply) parts.push(`<h5>Raw reply (before citation verification)</h5>${pre(t.rawReply)}`);
  return section("Transcript", parts.join(""), !t.pass);
}

function trialHtml(t: TrialResult): string {
  const cost = usd(t.usage.costUsd) + (t.usage.unknownCostCalls ? ` (+${t.usage.unknownCostCalls} unpriced)` : "");
  const head = `${trialBadge(t)} trial ${t.trial}${t.status === "skipped" ? "" : ` · ${t.latencyMs} ms · ${cost} · ${t.steps} steps`}`;
  if (t.status === "skipped") return `<div class="trial skipped"><div class="trial-head">${head}</div>${t.error ? `<p class="meta">${escapeHtml(t.error)}</p>` : ""}</div>`;
  const notes = [t.error ? pre(t.error, "error") : "", t.stopReason && t.stopReason !== t.error ? `<p class="meta">Stopped: ${escapeHtml(t.stopReason)}</p>` : ""].join("");
  const course = t.course ? section("Course", `<p class="meta">Syllabus ${t.course.syllabusWritten ? "written" : "not written"}</p><ul>${t.course.lessons.map((l) => `<li>${escapeHtml(l.topic)} <span class="meta">${escapeHtml(l.status)} · ${l.sections.length} sections</span></li>`).join("")}</ul>`) : "";
  const tier2Attempts = t.attempts?.length ? section(`Attempts (${t.attempts.length})`, attempts(t.attempts)) : "";
  const body = [notes, checks(t), judge(t), toolCalls(t), dbDiff(t), turns(t), tier2Attempts, course, simulator(t), transcript(t)].join("");
  return `<div class="trial ${t.status === "invalid" ? "invalid" : t.pass ? "passed" : "failed"}"><div class="trial-head">${head}</div>${body}</div>`;
}

/** The drill-down: a `<details>` per case, open when a model failed it or a trial was invalid, with each model's trials in its own column. */
function cases(report: MatrixReport): string {
  const ids = [...new Set([...report.provenance.caseIds, ...report.trials.map((t) => t.caseId)])];
  const columns = report.scorecards.map((s) => key(s.model, s.effort));
  const blocks = ids.flatMap((id) => {
    const of = report.trials.filter((t) => t.caseId === id);
    if (!of.length) return [];
    const first = of[0]!;
    const byModel = columns.map((k) => of.filter((t) => key(t.model, t.effort) === k).sort((a, b) => a.trial - b.trial));
    const outcomes = byModel.map(outcome);
    const failed = outcomes.includes("fail");
    const invalid = outcomes.includes("invalid");
    const cls = ["case", ...(failed ? ["failing"] : []), ...(invalid ? ["invalid"] : [])].join(" ");
    const rubricMissed = of.some((t) => t.judge && (t.judge.status === "failed" || t.judge.verdicts.some((v) => !v.pass)));
    const chips = columns.map((k, i) => `<span class="chip">${escapeHtml(k)} ${OUTCOME_BADGE[outcomes[i]!]}</span>`).join("");
    const tags = first.tags.length ? ` <span class="meta">${first.tags.map(escapeHtml).join(", ")}</span>` : "";
    const grid = byModel.map((ts, i) => `<div class="col"><h4>${escapeHtml(columns[i]!)}</h4>${ts.length ? ts.map(trialHtml).join("") : '<p class="meta">Not run.</p>'}</div>`).join("");
    return [
      `<details class="${cls}" id="case-${escapeHtml(id.replace(/[^\w-]+/g, "-"))}"${failed || invalid ? " open" : ""}><summary><code>${escapeHtml(id)}</code> <span class="meta">${escapeHtml(first.pillar)}</span>${tags}${rubricMissed ? ` ${badge("rubric misses", "warn")}` : ""}<span class="chips">${chips}</span></summary><div class="scroll"><div class="grid" style="grid-template-columns: repeat(${Math.max(1, columns.length)}, minmax(340px, 1fr))">${grid}</div></div></details>`,
    ];
  });
  return blocks.join("\n");
}

function summary(report: MatrixReport): string {
  const ids = [...new Set(report.trials.map((t) => t.caseId))];
  const failing = ids.filter((id) => report.trials.some((t) => t.caseId === id && counts(t) && !t.pass)).length;
  const skipped = report.trials.filter((t) => t.status === "skipped").length;
  const invalid = report.trials.filter((t) => t.status === "invalid").length;
  return `<p class="lede">${report.scorecards.length} model configuration(s) · ${ids.length} case(s) · ${report.trials.length} trial(s) · <strong>${failing}</strong> case(s) with a failing trial${skipped ? ` · ${skipped} skipped` : ""}${invalid ? ` · ${invalid} invalid` : ""}</p>`;
}

const STYLE = `
:root { color-scheme: light dark; --bg: #faf8f3; --fg: #1f1d1a; --muted: #6b665d; --line: #e3ded3; --card: #ffffff; --brand: #b7791f;
  --pass: #1f7a4d; --pass-bg: #e3f3ea; --fail: #b3261e; --fail-bg: #fbe7e5; --warn: #8a5a00; --warn-bg: #fdf0d5; --code: #f1ede4; }
@media (prefers-color-scheme: dark) { :root { --bg: #16150f; --fg: #ece8df; --muted: #a39e93; --line: #34312a; --card: #1e1c17; --brand: #e0a33a;
  --pass: #6fd3a0; --pass-bg: #173326; --fail: #f2928a; --fail-bg: #3a1b18; --warn: #f0c46a; --warn-bg: #3a2e12; --code: #2a2720; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1400px; margin: 0 auto; padding: 24px 16px 64px; }
h1 { font-size: 22px; margin: 0 0 4px; } h1 span { color: var(--brand); }
h2 { font-size: 17px; margin: 32px 0 12px; border-bottom: 1px solid var(--line); padding-bottom: 6px; }
h4 { margin: 0 0 8px; font-size: 13px; word-break: break-all; } h5 { margin: 10px 0 4px; font-size: 12px; color: var(--muted); }
code, pre { font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
code { background: var(--code); padding: 0 4px; border-radius: 4px; }
pre { background: var(--code); padding: 8px 10px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; margin: 4px 0; max-height: 480px; overflow: auto; }
pre.error { background: var(--fail-bg); color: var(--fail); }
.meta, .lede { color: var(--muted); } .meta { font-size: 12px; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
table.matrix { background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
table.matrix td { font-variant-numeric: tabular-nums; white-space: nowrap; }
table.matrix tr.sub th { padding-left: 24px; font-weight: normal; color: var(--muted); }
td.best { background: var(--pass-bg); color: var(--pass); font-weight: 600; }
table.small { font-size: 12px; } table.small td, table.small th { padding: 3px 6px; }
tr.bad td, li.bad, code.bad { color: var(--fail); } li.ok .mark, tr.ok td:first-child { color: var(--pass); }
.prov { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 8px 0 0; font-size: 12px; } .prov div { display: flex; gap: 6px; }
.prov dt { color: var(--muted); } .prov dd { margin: 0; word-break: break-all; }
.badge { display: inline-block; padding: 0 7px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 18px; }
.badge.pass { background: var(--pass-bg); color: var(--pass); } .badge.fail { background: var(--fail-bg); color: var(--fail); }
.badge.warn { background: var(--warn-bg); color: var(--warn); } .badge.muted { background: var(--code); color: var(--muted); }
details.case { background: var(--card); border: 1px solid var(--line); border-radius: 8px; margin: 8px 0; }
details.case.failing { border-left: 3px solid var(--fail); } details.case.invalid:not(.failing) { border-left: 3px solid var(--warn); }
details.case > summary { padding: 8px 12px; cursor: pointer; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; } .chip { font-size: 11px; color: var(--muted); }
.grid { display: grid; gap: 12px; padding: 0 12px 12px; }
.col { min-width: 0; }
.trial { border: 1px solid var(--line); border-radius: 6px; padding: 8px; margin-bottom: 8px; }
.trial.failed { border-color: var(--fail); } .trial.invalid { border-color: var(--warn); } .trial.skipped { opacity: .7; }
.trial-head { font-size: 12px; margin-bottom: 4px; }
details.section { margin: 6px 0; } details.section > summary, details.turn > summary, details.doc > summary { cursor: pointer; font-size: 12px; font-weight: 600; }
details.turn { margin: 4px 0 4px 8px; }
ul { margin: 4px 0; padding-left: 18px; } ul.checks, ul.attempts { list-style: none; padding-left: 0; }
ul.errors { color: var(--fail); font-size: 11px; margin: 2px 0; }
.msg, .step { margin: 6px 0; } .who { display: block; font-size: 11px; font-weight: 600; color: var(--muted); }
.msg.learner pre { border-left: 3px solid var(--brand); } .msg.past { opacity: .8; }
`;

/** Renders a matrix report as one self-contained HTML page. */
export function renderHtmlScorecard(report: MatrixReport): string {
  const title = `Mivra harness benchmark · ${report.provenance.gitSha}`;
  const cards: Scorecard[] = report.scorecards;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1><span>Mivra</span> harness benchmark</h1>
<p class="meta">${escapeHtml(provenanceLine(report.provenance))}</p>
${provenance(report)}
</header>
${summary(report)}
<h2>Model comparison</h2>
${cards.length ? matrix(report) : '<p class="meta">No trials.</p>'}
<h2>Cases</h2>
<p class="meta">Each case lists every model's trials side by side. Cases a model failed start open. Replies, tool inputs, documents and judge evidence are shown as text, never rendered.</p>
${cases(report)}
</main>
</body>
</html>
`;
}
