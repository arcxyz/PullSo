// What a changed CI workflow or agent configuration can do now: a card above the file's diff,
// and a line per file in the overview. The changes come from core/capabilities.ts.
import type { CapabilityChange, CapabilityReport } from '../core/types.ts';
import { empty, html } from './html.ts';
import type { Texts } from './texts.ts';

const baseName = (path: string) => path.split('/').at(-1) ?? path;

/** "2 new · 1 removed": what a file's change means in capabilities. */
export function capabilitySummary(texts: Texts, report: CapabilityReport): string {
  const { t } = texts;
  const count = (change: CapabilityChange['change']) => report.changes.filter((c) => c.change === change).length;
  const parts = [
    count('added') ? t('cap.added', { count: count('added') }) : '',
    count('removed') ? t('cap.removed', { count: count('removed') }) : '',
    count('changed') ? t('cap.changed', { count: count('changed') }) : '',
  ];
  return parts.filter(Boolean).join(' · ') || t('cap.none');
}

/** Rows shown before "Show more". */
const CAPABILITY_ROWS = 12;

/** `*` stands for every permission scope, MCP server or tool. */
function shown(texts: Texts, aspect: CapabilityChange['aspect'], value: string): string {
  if (value !== '*') return value;
  return texts.t(aspect === 'permission' ? 'cap.all.scopes' : aspect === 'mcp-server' ? 'cap.all.servers' : 'cap.all.tools');
}

/**
 * What the file lets run, use or reach that it did not before, and what it no longer does,
 * with the changes a reviewer must look at first.
 */
export function capabilityCard(texts: Texts, report: CapabilityReport) {
  const { t } = texts;
  if (report.error) return html`<div class="deps caps"><p class="muted">${t('cap.error', { message: report.error })}</p></div>`;
  const risky = report.changes.filter((c) => c.risk).length;
  const row = (change: CapabilityChange) => {
    const value = change.change === 'changed' ? `${change.from || t('cap.default')} → ${change.to || t('cap.default')}` : (change.to ?? change.from);
    return html`<li data-kind="${change.change}">
      <span class="caps-aspect">${t(`cap.aspect.${change.aspect}`)}</span>
      ${change.name === '*' ? html`<span class="deps-name">${shown(texts, change.aspect, change.name)}</span>` : html`<code class="deps-name">${change.name}</code>`}
      ${value ? html`<span class="deps-versions">${value}</span>` : empty}
      <span class="deps-kind">${t(`cap.change.${change.change}`)}${change.where ? html` · ${t('cap.where', { where: change.where })}` : empty}</span>
      ${change.risk ? html`<span class="tag tag-warn">${t(`cap.risk.${change.risk}`)}</span>` : empty}
    </li>`;
  };
  const rest = report.changes.slice(CAPABILITY_ROWS);
  return html`<div class="deps caps">
    <p class="deps-head"><strong>${t(`cap.title.${report.kind}`)}</strong> <span class="muted">${baseName(report.path)}</span></p>
    <p>${capabilitySummary(texts, report)}</p>
    ${risky ? html`<p class="deps-risky">${t('cap.risky', { count: risky })}</p>` : empty}
    ${report.changes.length ? html`<ul class="deps-list">${report.changes.slice(0, CAPABILITY_ROWS).map(row)}</ul>` : empty}
    ${rest.length
      ? html`<details>
          <summary>${t('cap.more', { count: rest.length })}</summary>
          <ul class="deps-list">${rest.map(row)}</ul>
        </details>`
      : empty}
  </div>`;
}
