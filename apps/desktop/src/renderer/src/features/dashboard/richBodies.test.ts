import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GaugeBody, KanbanBody, KpisBody, MediaBody, TimelineBody, heatmapGrid } from './richBodies';

describe('the richer Dashboard cards', () => {
  it('lays a heatmap\'s days out as weeks from Monday, the busiest days darkest', () => {
    // 2026-12-07 is a Monday
    const { weeks, cells } = heatmapGrid([{ date: '2026-12-09', value: 1 }, { date: '2026-12-15', value: 8 }, { date: '2026-12-09', value: 1 }]);
    expect(weeks).toBe(2);
    expect(cells[0]).toMatchObject({ date: '2026-12-07', week: 0, weekday: 0, level: 0 });
    expect(cells.find((c) => c.date === '2026-12-09')).toMatchObject({ value: 2, weekday: 2, level: 1 });
    expect(cells.at(-1)).toMatchObject({ date: '2026-12-15', week: 1, weekday: 1, level: 4 });
    expect(heatmapGrid([])).toEqual({ weeks: 0, cells: [] });
  });

  it('draws numbers in a row, a gauge, a timeline and a kanban board from their data', () => {
    const kpis = renderToStaticMarkup(createElement(KpisBody, { data: { items: [{ label: 'MRR', value: 12400, change: '+8%', trend: 'up' }, { label: 'Churn', value: 1.9, unit: '%' }] } }));
    expect(kpis).toContain('MRR');
    expect(kpis).toContain('+8%');
    expect(kpis).toContain('Churn');
    const gauge = renderToStaticMarkup(createElement(GaugeBody, { data: { value: 150, max: 200, unit: 'GB', label: 'Disk' } }));
    expect(gauge).toContain('aria-label="150 GB (0–200)"');
    expect(gauge).toContain('Disk');
    const timeline = renderToStaticMarkup(createElement(TimelineBody, { data: { items: [{ time: '09:40', title: 'Deployed', tone: 'ok' }, { time: '11:02', title: 'Rolled back', detail: 'p95 1.8 s' }] } }));
    expect(timeline.match(/<li/g)).toHaveLength(2);
    expect(timeline).toContain('p95 1.8 s');
    const kanban = renderToStaticMarkup(createElement(KanbanBody, { data: { columns: [{ name: 'To do', cards: [{ text: 'Renew', meta: 'Fri' }] }, { name: 'Done', cards: [] }] } }));
    expect(kanban.match(/<section/g)).toHaveLength(2);
    expect(kanban).toContain('aria-label="To do"');
    expect(kanban).toContain('Renew');
  });

  it('plays a video in the card and a sound under its name, both from the computer\'s own files', () => {
    const video = renderToStaticMarkup(createElement(MediaBody, { data: { url: '/files/file_a', type: 'video', name: 'demo.mp4' } }));
    expect(video).toMatch(/^<video [^>]*controls/);
    const audio = renderToStaticMarkup(createElement(MediaBody, { data: { url: '/files/file_b', type: 'audio', name: 'standup.wav' } }));
    expect(audio).toContain('<audio');
    expect(audio).toContain('standup.wav');
    expect(audio).not.toContain('https://');
  });
});
