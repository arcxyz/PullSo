// What a changed schema file or migration does to the data model: a card above the file's
// diff with one box per table or enum the PR touches, and a line per file in the overview.
// The changes come from core/schema/.
import type { SchemaChange, SchemaReport } from '../core/types.ts';
import { empty, html } from './html.ts';
import type { Texts } from './texts.ts';

const baseName = (path: string) => path.split('/').at(-1) ?? path;

/** One table or enum the PR touches, with its own changes. */
interface Box {
  name: string;
  enum: boolean;
  change: SchemaChange['change'];
  /** The table's or enum's own change, when it was added, removed or renamed. */
  own?: SchemaChange;
  rows: SchemaChange[];
}

/** The changes by table or enum, in the order the schema has them. */
function boxes(report: SchemaReport): Box[] {
  const out = new Map<string, Box>();
  for (const change of report.changes) {
    const isEnum = change.aspect === 'enum' || change.aspect === 'enum-value';
    const key = `${isEnum ? 'enum' : 'model'}:${change.model}`;
    const box = out.get(key) ?? { name: change.model, enum: isEnum, change: 'changed', rows: [] };
    if (change.aspect === 'model' || change.aspect === 'enum') {
      box.own = change;
      box.change = change.change;
    } else box.rows.push(change);
    out.set(key, box);
  }
  return [...out.values()];
}

/** "1 new table · 2 tables changed · 1 new enum". */
export function schemaSummary(texts: Texts, report: SchemaReport): string {
  const { t } = texts;
  const all = boxes(report);
  const count = (isEnum: boolean, change: SchemaChange['change']) => all.filter((b) => b.enum === isEnum && b.change === change).length;
  const parts = (['added', 'removed', 'changed'] as const).flatMap((change) => [
    count(false, change) ? t(`schema.tables.${change}`, { count: count(false, change) }) : '',
    count(true, change) ? t(`schema.enums.${change}`, { count: count(true, change) }) : '',
  ]);
  return parts.filter(Boolean).join(' · ') || t('schema.none');
}

/** Tables shown before "Show more". */
const SCHEMA_BOXES = 8;
/** Statements PullSo did not read, listed by their first words. */
const SKIPPED_SHOWN = 5;

/**
 * The tables and enums the PR adds, removes or changes, each with the columns, relations,
 * indexes or values that change and how many fields stay as they were. Changes that put the
 * rows already stored at risk carry a tag.
 */
export function schemaCard(texts: Texts, report: SchemaReport) {
  const { t } = texts;
  if (report.error) return html`<div class="deps schema"><p class="muted">${t('schema.error', { message: report.error })}</p></div>`;
  const risky = report.changes.filter((c) => c.risk).length;
  const row = (change: SchemaChange, inNew: boolean) => {
    // A relation reads as the table it points to; its @relation arguments are in the diff below.
    const target = (declaration: string | undefined) => `→ ${declaration?.split(' ')[0] ?? ''}`;
    const value =
      change.change === 'changed'
        ? `${change.from} → ${change.to}`
        : change.aspect === 'relation'
          ? target(change.to ?? change.from)
          : (change.to ?? change.from);
    const aspect = change.aspect === 'field' ? '' : t(`schema.aspect.${change.aspect as 'relation' | 'index' | 'enum-value' | 'data'}`);
    return html`<li data-kind="${change.change}">
      ${change.aspect === 'index' ? html`<code class="deps-versions">${change.name}</code>` : html`<code class="deps-name">${change.name}</code>`}
      ${value ? html`<code class="deps-versions">${value}</code>` : empty}
      ${aspect || !inNew ? html`<span class="deps-kind">${[aspect, inNew || change.aspect === 'data' ? '' : t(`schema.change.${change.change}`)].filter(Boolean).join(' · ')}</span>` : empty}
      ${change.risk ? html`<span class="tag tag-warn">${t(`schema.risk.${change.risk}`)}</span>` : empty}
    </li>`;
  };
  const box = (item: Box) => {
    // SQLite rebuilds a table by copying it; a table dropped and created again loses its rows.
    const own = item.enum ? undefined : item.own?.to;
    const view = !item.enum && (item.own?.to === 'view' || item.own?.from === 'view') && item.change !== 'changed';
    const kind = item.enum
      ? t(`schema.enum.${item.change}`)
      : own === 'rebuilt'
        ? t('schema.rebuilt')
        : own === 'recreated'
          ? t('schema.recreated')
          : view
            ? t(`schema.view.${item.change as 'added' | 'removed'}`)
            : t(`schema.model.${item.change}`);
    const renamed = item.own?.change === 'changed' && item.own.from ? t('schema.renamed', { from: item.own.from }) : '';
    const unchanged = item.enum ? 0 : (report.unchanged[item.name] ?? 0);
    const removedWhole = item.change === 'removed';
    return html`<section class="schema-box" data-kind="${item.change}">
      <p class="schema-name">${item.name ? html`<code>${item.name}</code>` : html`<span>${t('schema.noTable')}</span>`} <span class="deps-kind">${item.name ? kind : ''}${renamed ? html` · ${renamed}` : empty}</span>
        ${item.own?.risk ? html`<span class="tag tag-warn">${t(`schema.risk.${item.own.risk}`)}</span>` : empty}</p>
      ${item.rows.length ? html`<ul class="deps-list">${item.rows.map((r) => row(r, item.change === 'added'))}</ul>` : empty}
      ${item.enum && item.change !== 'changed' && !item.rows.length ? html`<p class="deps-versions">${item.own?.to ?? item.own?.from ?? ''}</p>` : empty}
      ${unchanged && !removedWhole && item.change !== 'added' ? html`<p class="muted">${t('schema.unchanged', { count: unchanged })}</p>` : empty}
    </section>`;
  };
  const all = boxes(report);
  const rest = all.slice(SCHEMA_BOXES);
  const skipped = report.skipped ?? [];
  // Where the changes come from: the schema next to its migrations, snapshots, or a migration's statements.
  const basis =
    report.kind === 'prisma'
      ? report.changes.length
        ? report.migrations.length
          ? html`<p class="muted">${t('schema.migrations', { count: report.migrations.length })} ${report.migrations.map((path, i) => html`${i ? ', ' : ''}<code>${path.split('/').slice(-2).join('/')}</code>`)}</p>`
          : html`<p class="muted">${t('schema.noMigration')}</p>`
        : empty
      : report.kind === 'drizzle'
        ? html`<p class="muted">${t('schema.basis.drizzle', { count: report.migrations.length })} ${report.migrations.map((path, i) => html`${i ? ', ' : ''}<code>${baseName(path)}</code>`)}</p>`
        : report.basis === 'statements'
          ? html`<p class="muted">${t('schema.basis.statements')}</p>`
          : empty;
  return html`<div class="deps schema">
    <p class="deps-head"><strong>${t('schema.title')}</strong> <span class="muted">${baseName(report.path)}</span></p>
    <p>${schemaSummary(texts, report)}</p>
    ${report.edited ? html`<p class="deps-risky">${t('schema.edited')}</p>` : empty}
    ${risky ? html`<p class="deps-risky">${t('schema.risky', { count: risky })}</p>` : empty}
    ${basis}
    ${all.length ? html`<div class="schema-boxes">${all.slice(0, SCHEMA_BOXES).map(box)}</div>` : empty}
    ${rest.length
      ? html`<details>
          <summary>${t('schema.more', { count: rest.length })}</summary>
          <div class="schema-boxes">${rest.map(box)}</div>
        </details>`
      : empty}
    ${skipped.length
      ? html`<p class="muted">${t('schema.skipped')} ${skipped.slice(0, SKIPPED_SHOWN).map((text, i) => html`${i ? ', ' : ''}<code>${text}</code>`)}${skipped.length > SKIPPED_SHOWN ? html` ${t('schema.skippedMore', { count: skipped.length - SKIPPED_SHOWN })}` : empty}</p>`
      : empty}
  </div>`;
}
