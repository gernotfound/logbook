import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DataChart, { type ChartSeries } from '../../../src/components/UI/DataChart';
import WeightChart from '../../../src/components/Home/WeightChart';
import { axisTicks, curvePath } from '../../../src/components/UI/chartGeometry';

// jsdom measures nothing: the chart keeps its 320 x 240 default, with the origin at 0, 0.
const at = (mark: Element) => ({
    clientX: Number(mark.getAttribute('cx') ?? Number(mark.getAttribute('x')) + Number(mark.getAttribute('width')) / 2),
    clientY: Number(mark.getAttribute('cy') ?? Number(mark.getAttribute('y')) + Number(mark.getAttribute('height')) / 2),
});
const marks = (shape: string) => [...document.querySelectorAll(`svg ${shape}`)];
const tip = () => document.querySelector('.data-chart-tip')?.textContent ?? null;

describe('axis values', () => {
    it.each<[string, Array<number | null>, boolean, number, number, number]>([
        ['starts from zero', [10200, 3500], true, 0, 12000, 7],
        ['frames a weight range', [78, 80.7, null], false, 78, 81, 7],
        ['frames a single value', [80], false, 76, 84, 9],
        ['has a range without data', [null], true, 0, 1, 11],
    ])('%s', (_case, values, fromZero, first, last, count) => {
        const ticks = axisTicks(values, fromZero);
        expect([ticks[0], ticks.at(-1), ticks.length]).toEqual([first, last, count]);
    });

    it('covers any range with few round values', () => {
        for (const min of [0, 0.3, 55.55, 79.9, 1999]) for (const span of [0.1, 0.7, 3, 47, 980, 123456]) {
            const ticks = axisTicks([min, min + span], false);
            expect(ticks.length).toBeLessThanOrEqual(11);
            expect(ticks[0]).toBeLessThanOrEqual(min);
            expect(ticks.at(-1)).toBeGreaterThanOrEqual(min + span - 1e-9);
            expect(Math.max(...ticks.map(tick => String(tick).length))).toBeLessThan(9);
        }
    });

    it('keeps the curve inside the plot', () => {
        const path = curvePath([{ x: 0, y: 100 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 100 }], 0, 100);
        const heights = path.match(/-?[\d.]+/g)!.map(Number).filter((_, index) => index % 2 === 1);
        expect(Math.min(...heights)).toBeGreaterThanOrEqual(0);
        expect(Math.max(...heights)).toBeLessThanOrEqual(100);
    });
});

describe('weight chart', () => {
    const chartData = { labels: ['01/11', '02/11', '03/11', '04/11'], values: [80.4, null, null, 79.9] };

    it('draws only recorded days and answers with the closest one', () => {
        render(<WeightChart chartData={chartData} />);
        const chart = screen.getByRole('img', { name: 'Andamento del peso corporeo in chilogrammi' });
        const [first, last] = marks('circle').map(at);
        expect(marks('circle')).toHaveLength(2);
        fireEvent.mouseMove(chart, { clientX: first.clientX + (last.clientX - first.clientX) * 0.4, clientY: 100 });
        expect(tip()).toBe('Data: 01/11Peso: 80.4 kg');
        fireEvent.touchStart(chart, { touches: [{ clientX: last.clientX - 5, clientY: 100 }] });
        expect(tip()).toBe('Data: 04/11Peso: 79.9 kg');
        fireEvent.pointerDown(document.body);
        expect(tip()).toBeNull();
    });
});

describe('volume and calories on two axes', () => {
    const series: [ChartSeries, ChartSeries] = [
        { kind: 'bar', name: 'Volume', values: [10, 20], color: 'red', fromZero: true, formatTick: value => `${value} kg`, describe: index => `V${index}` },
        { kind: 'line', name: 'Calorie', values: [null, 2000], color: 'blue', fromZero: true, formatTick: value => `${value} kcal`, describe: index => `C${index}` },
    ];

    it('describes the values of the week, without the missing ones', () => {
        const onSelect = vi.fn();
        render(<DataChart ariaLabel="Prova" labels={['a', 'b']} series={series} titleOf={index => `T${index}`} onSelect={onSelect} />);
        const chart = screen.getByRole('img');
        const [first, second] = marks('rect').map(at);
        fireEvent.mouseMove(chart, first);
        expect(tip()).toBe('T0V0');
        fireEvent.mouseMove(chart, second);
        expect(tip()).toBe('T1V1C1');
        fireEvent.click(chart, second);
        expect(onSelect).toHaveBeenCalledExactlyOnceWith(1);
        fireEvent.mouseMove(chart, { clientX: 0, clientY: 0 });
        expect(tip()).toBeNull();
    });

    it('hides and shows a series from the legend', () => {
        render(<DataChart ariaLabel="Prova" labels={['a', 'b']} series={series} titleOf={String} />);
        const legend = screen.getByRole('button', { name: 'Calorie', pressed: true });
        fireEvent.click(legend);
        expect(marks('circle')).toHaveLength(0);
        expect(screen.queryByText('2000 kcal')).toBeNull();
        fireEvent.click(legend);
        expect(marks('circle')).toHaveLength(1);
    });
});
