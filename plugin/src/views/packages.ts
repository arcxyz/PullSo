// What a PR's lockfile changes mean in packages: a card above the lockfile's diff, and a
// line per lockfile in the overview. The packages come from core/dependencies.ts.
import { dependencyCounts } from '../core/dependencies.ts';
import type { DependencyChange, DependencyReport } from '../core/types.ts';
import { empty, html } from './html.ts';
import type { Texts } from './texts.ts';

const baseName = (path: string) => path.split('/').at(-1) ?? path;

/** "3 added · 2 upgraded · 1 to a new major version": what a lockfile's change means in packages. */
export function dependencySummary(texts: Texts, report: DependencyReport): string {
  const { t } = texts;
  const c = dependencyCounts(report.changes);
  const parts = [
    c.added ? t('deps.added', { count: c.added }) : '',
    c.removed ? t('deps.removed', { count: c.removed }) : '',
    c.upgraded ? t('deps.upgraded', { count: c.upgraded }) : '',
    c.downgraded ? t('deps.downgraded', { count: c.downgraded }) : '',
    c.changed ? t('deps.changed', { count: c.changed }) : '',
    c.major ? t('deps.majors', { count: c.major }) : '',
  ];
  return parts.filter(Boolean).join(' · ') || t('deps.none');
}

/** Rows shown before "Show more" in a long package list. */
const DEPENDENCY_ROWS = 30;

const versionsOf = (versions: readonly string[]) => (versions.length > 3 ? `${versions.slice(0, 3).join(', ')}…` : versions.join(', '));

/**
 * The packages a lockfile adds, removes or moves to another version: what its diff means,
 * so nobody has to read it. Risky changes (install scripts, sources outside the registry)
 * and direct dependencies come first.
 */
export function dependencyCard(texts: Texts, report: DependencyReport) {
  const { t } = texts;
  if (report.error) return html`<div class="deps"><p class="muted">${t('deps.error', { message: report.error })}</p></div>`;
  const risky = dependencyCounts(report.changes).risky;
  const row = (change: DependencyChange) => html`<li data-kind="${change.kind}">
    <code class="deps-name">${change.name}</code>
    <span class="deps-versions">${change.kind === 'added'
      ? versionsOf(change.to)
      : change.kind === 'removed'
        ? versionsOf(change.from)
        : `${versionsOf(change.from)} → ${versionsOf(change.to)}`}</span>
    <span class="deps-kind">${t(`deps.kind.${change.kind}`)}</span>
    ${change.direct ? html`<span class="tag">${t('deps.direct')}</span>` : empty}
    ${change.dev ? html`<span class="tag">${t('deps.dev')}</span>` : empty}
    ${change.major ? html`<span class="tag tag-warn">${t('deps.major')}</span>` : empty}
    ${change.installScript ? html`<span class="tag tag-warn">${t('deps.installScript')}</span>` : empty}
    ${change.source ? html`<span class="tag tag-warn" title="${change.source}">${t('deps.source')}</span>` : empty}
  </li>`;
  const rest = report.changes.slice(DEPENDENCY_ROWS);
  return html`<div class="deps">
    <p class="deps-head"><strong>${t('deps.title', { path: baseName(report.path) })}</strong> <span class="muted">${report.manager}</span></p>
    <p>${dependencySummary(texts, report)}</p>
    ${risky ? html`<p class="deps-risky">${t('deps.risky', { count: risky })}</p>` : empty}
    ${report.changes.length ? html`<ul class="deps-list">${report.changes.slice(0, DEPENDENCY_ROWS).map(row)}</ul>` : empty}
    ${rest.length
      ? html`<details>
          <summary>${t('deps.more', { count: rest.length })}</summary>
          <ul class="deps-list">${rest.map(row)}</ul>
        </details>`
      : empty}
  </div>`;
}
