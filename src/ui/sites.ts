import { type PerspectiveCamera, Vector3 } from 'three';
import { arrived } from '../sim/building';
import { Building, kindOf, siteMidX, siteMidY, siteX0, siteY0 } from '../sim/buildings';
import type { TileMap } from '../sim/map';
import { MAX_SITES, type Orders, SiteState } from '../sim/orders';
import type { SimFrame } from '../frame';
import { BUILDING_WORDS, neededGoods } from './buildings';
import './sites.css';

/** The label hangs this far above the highest tile of a site, clear of the frame at its full height. */
const ANCHOR_HEIGHT = 2.8;

export interface SiteProgress {
  /** Units arrived of each good the site needs, in `neededGoods` order. */
  readonly arrived: readonly number[];
  /** Whole percent of the building work done, or null while the site still waits for a unit. */
  readonly percent: number | null;
}

/** What has arrived at a site and how far its building work is, from the main thread's copy of the map and the orders. */
export function siteProgress(map: TileMap, orders: Orders, slot: number): SiteProgress {
  const kind = kindOf(orders.sites, slot);
  const goods = neededGoods(kind);
  const units = goods.map(({ good }) => arrived(map, orders, slot, good));
  const supplied = goods.every(({ needs }, index) => units[index]! >= needs);
  const percent = supplied ? Math.floor((orders.sites.work[slot]! * 100) / kind.workTicks) : null;
  return { arrived: units, percent };
}

/** The unfinished sites one label reads, and the slot of the site it hangs over. */
export interface LabelGroup {
  readonly over: number;
  readonly slots: readonly number[];
}

/**
 * The unfinished sites grouped by the label that reads them: each palisade site with every palisade site it touches,
 * side or corner, and through them, so that a line of sites reads as one, and every other site on its own. A group's
 * label hangs over its site nearest the middle of its sites, the first of them in slot order on a tie.
 */
export function labelGroups(orders: Orders): LabelGroup[] {
  const { sites, siteOf, size } = orders;
  const unfinishedPalisade = (slot: number) => slot >= 0 && sites.state[slot] === SiteState.Site && sites.kind[slot] === Building.Palisade;
  const grouped = new Uint8Array(sites.used);
  const groups: LabelGroup[] = [];
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.state[slot] !== SiteState.Site || grouped[slot]) continue;
    if (!unfinishedPalisade(slot)) {
      groups.push({ over: slot, slots: [slot] });
      continue;
    }
    const slots = [slot];
    grouped[slot] = 1;
    for (let next = 0; next < slots.length; next++) {
      const x = siteX0(sites, slots[next]!);
      const y = siteY0(sites, slots[next]!);
      for (let ny = Math.max(y - 1, 0); ny <= Math.min(y + 1, size - 1); ny++) {
        for (let nx = Math.max(x - 1, 0); nx <= Math.min(x + 1, size - 1); nx++) {
          const touching = siteOf[ny * size + nx]!;
          if (!unfinishedPalisade(touching) || grouped[touching]) continue;
          grouped[touching] = 1;
          slots.push(touching);
        }
      }
    }
    slots.sort((a, b) => a - b);
    const midX = slots.reduce((sum, at) => sum + siteMidX(sites, at), 0) / slots.length;
    const midY = slots.reduce((sum, at) => sum + siteMidY(sites, at), 0) / slots.length;
    const away = (at: number) => (siteMidX(sites, at) - midX) ** 2 + (siteMidY(sites, at) - midY) ** 2;
    groups.push({ over: slots.reduce((best, at) => (away(at) < away(best) ? at : best)), slots });
  }
  return groups;
}

/** What has arrived at a group of sites of one kind and how far its building work is, each the total over its sites. */
export interface GroupProgress extends SiteProgress {
  /** Units needed of each good, in `neededGoods` order. */
  readonly needs: readonly number[];
}

/**
 * The totals of a group of sites of one kind: the units arrived and needed of each good, and the whole percent of the
 * building work done, or null while no site of the group has all its units. A group of one reads as `siteProgress`.
 */
export function groupProgress(map: TileMap, orders: Orders, slots: readonly number[]): GroupProgress {
  const kind = kindOf(orders.sites, slots[0]!);
  const goods = neededGoods(kind);
  const units = goods.map(() => 0);
  let work = 0;
  let supplied = false;
  for (const slot of slots) {
    const { arrived: here, percent } = siteProgress(map, orders, slot);
    here.forEach((count, index) => (units[index]! += count));
    work += orders.sites.work[slot]!;
    supplied ||= percent !== null;
  }
  return {
    arrived: units,
    needs: goods.map(({ needs }) => needs * slots.length),
    percent: supplied ? Math.floor((work * 100) / (kind.workTicks * slots.length)) : null,
  };
}

interface Label {
  readonly node: HTMLElement;
  readonly anchor: Vector3;
  readonly values: readonly HTMLElement[];
  readonly bar: HTMLElement;
  readonly fill: HTMLElement;
  readonly percent: HTMLElement;
  readonly waiting: HTMLElement;
}

/** The accessible name of a label: its kind's site, or for a line of palisade sites, the line and how many sites it holds. */
export function labelName(orders: Orders, { over, slots }: LabelGroup): string {
  const { title } = BUILDING_WORDS[orders.sites.kind[over] as Building];
  return slots.length === 1 ? `${title} site` : `${title} line of ${slots.length} sites`;
}

function createLabel(map: TileMap, orders: Orders, slot: number): Label {
  const { size, sites } = orders;
  const node = document.createElement('section');
  node.className = 'site-label';
  node.setAttribute('role', 'status');
  const list = document.createElement('dl');
  const values = neededGoods(kindOf(sites, slot)).map(({ label }) => {
    const name = document.createElement('dt');
    name.textContent = label;
    const value = document.createElement('dd');
    list.append(name, value);
    return value;
  });
  const work = document.createElement('p');
  work.className = 'site-work';
  const bar = document.createElement('span');
  bar.className = 'site-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Building work');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  const fill = document.createElement('span');
  bar.append(fill);
  const percent = document.createElement('span');
  percent.className = 'site-percent';
  const waiting = document.createElement('span');
  waiting.textContent = 'Waiting for materials';
  work.append(bar, percent, waiting);
  node.append(list, work);

  const x0 = siteX0(sites, slot);
  const y0 = siteY0(sites, slot);
  const { side } = kindOf(sites, slot);
  let highest = -Infinity;
  for (let y = y0; y < y0 + side; y++) {
    for (let x = x0; x < x0 + side; x++) highest = Math.max(highest, map.heights[y * size + x]!);
  }
  const anchor = new Vector3(siteMidX(sites, slot) - size / 2, highest + ANCHOR_HEIGHT, siteMidY(sites, slot) - size / 2);
  return { node, anchor, values, bar, fill, percent, waiting };
}

const setText = (node: HTMLElement, text: string) => {
  if (node.textContent !== text) node.textContent = text;
};

function showProgress(label: Label, { arrived: units, needs, percent }: GroupProgress): void {
  label.values.forEach((value, index) => setText(value, `${units[index]}/${needs[index]}`));
  const supplied = percent !== null;
  label.bar.hidden = !supplied;
  label.percent.hidden = !supplied;
  label.waiting.hidden = supplied;
  if (!supplied) return;
  setText(label.percent, `${percent}%`);
  label.bar.setAttribute('aria-valuenow', String(percent));
  label.fill.style.width = `${percent}%`;
}

/**
 * A label over each unfinished site, named by its kind: the units of each good
 * that have arrived of what the building needs, and the building work as a
 * bar, or that the site waits for materials. A line of palisade sites that
 * touch has one label, which reads the line's totals. Each label keeps its
 * pixel size at every zoom and follows its site across the screen.
 */
export function mountSiteLabels(root: HTMLElement, map: TileMap, orders: Orders, camera: PerspectiveCamera) {
  const layer = document.createElement('div');
  layer.className = 'site-labels';
  root.prepend(layer);
  const labels = new Map<number, Label>();
  const projected = new Vector3();

  const shown = new Uint8Array(MAX_SITES);
  const show = () => {
    shown.fill(0);
    for (const group of labelGroups(orders)) {
      let label = labels.get(group.over);
      if (!label) {
        label = createLabel(map, orders, group.over);
        labels.set(group.over, label);
        layer.append(label.node);
      }
      shown[group.over] = 1;
      const name = labelName(orders, group);
      if (label.node.getAttribute('aria-label') !== name) label.node.setAttribute('aria-label', name);
      showProgress(label, groupProgress(map, orders, group.slots));
    }
    for (const [slot, label] of labels) {
      if (shown[slot]) continue;
      label.node.remove();
      labels.delete(slot);
    }
  };

  return {
    /** Takes in a frame from the worker, after the world has applied its tile and order changes. */
    heard(data: SimFrame) {
      if (data.tiles.length > 0 || data.orders.sites.length > 0) show();
    },
    /** Moves each label over its site. Call once a frame, after the scene has rendered, so that the camera's matrices are current. */
    follow() {
      const width = layer.clientWidth;
      const height = layer.clientHeight;
      for (const label of labels.values()) {
        projected.copy(label.anchor).project(camera);
        const onScreen = Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && Math.abs(projected.z) <= 1;
        label.node.hidden = !onScreen;
        if (!onScreen) continue;
        const x = ((projected.x + 1) / 2) * width;
        const y = ((1 - projected.y) / 2) * height;
        label.node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
    },
  };
}
