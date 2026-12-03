import { Building, Job, jobAt, kindOf } from '../sim/buildings';
import { Good, type Unit, stockpiled } from '../sim/goods';
import type { TileMap } from '../sim/map';
import { Claim, type Orders, SiteState, SiteSwitch, switchedOn } from '../sim/orders';
import { StoreKind, storeKind } from '../sim/stores';
import { VillagerState } from '../sim/villagerState';
import type { SimFrame } from '../frame';
import './stockpiles.css';

const SHOWN: readonly { readonly good: Good; readonly label: string }[] = [
  { good: Good.Log, label: 'Logs' },
  { good: Good.Stone, label: 'Stone' },
  { good: Good.Hide, label: 'Hides' },
];

const FOOD_SHOWN: readonly { readonly kind: StoreKind; readonly label: string }[] = [
  { kind: StoreKind.Common, label: 'Barn and camp food' },
  { kind: StoreKind.Home, label: 'Food in homes' },
];

/** The firewood in woodsheds and at the camp, as one total, and the firewood in homes. */
const FIREWOOD_SHOWN: readonly { readonly kinds: readonly StoreKind[]; readonly label: string }[] = [
  { kinds: [StoreKind.Workshop, StoreKind.Common], label: 'Firewood in stores' },
  { kinds: [StoreKind.Home], label: 'Firewood in homes' },
];

/** The goods the workshops make that the panel counts, each as the total in every workshop that makes it. */
const MADE_SHOWN: readonly { readonly good: Unit; readonly label: string }[] = [{ good: Good.Spear, label: 'Spears in huts' }];

const JOBS_SHOWN: readonly { readonly label: string }[] = [{ label: 'Settlers with a job' }, { label: 'Settlers with no job' }, { label: 'Children' }];

/** The row that counts the levied men, shown only while the levy stands. */
export const LEVY_SHOWN = { label: 'Levied men' } as const;

/** The row that counts the finished palisade segments, gates among them, shown only while one stands. */
export const PALISADE_SHOWN = { label: 'Palisade segments' } as const;

/** The row that counts the gates, shown only while one stands. */
export const GATES_SHOWN = { label: 'Gates' } as const;

/** The finished palisade segments, gates among them, and the gates. */
export function palisadeCounts(orders: Orders): { readonly segments: number; readonly gates: number } {
  const { sites } = orders;
  let segments = 0;
  let gates = 0;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.kind[slot] !== Building.Palisade || sites.state[slot] !== SiteState.Built) continue;
    segments++;
    if (switchedOn(orders, slot, SiteSwitch.Gate)) gates++;
  }
  return { segments, gates };
}

/** The units of a good in the stores of each kind, from the units in each store by store id. */
export function storeTotals(orders: Orders, held: Uint16Array): Record<StoreKind, number> {
  const totals: Record<StoreKind, number> = { [StoreKind.None]: 0, [StoreKind.Common]: 0, [StoreKind.Home]: 0, [StoreKind.Workshop]: 0 };
  for (let store = 0; store < held.length; store++) totals[storeKind(orders, store)] += held[store]!;
  return totals;
}

/** The units of a good in the finished workshops that make it, from the units of its output each workshop holds by site slot. */
export function workshopTotal(orders: Orders, workshopHeld: Uint16Array, good: Unit): number {
  const { sites } = orders;
  let total = 0;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.state[slot] === SiteState.Built && kindOf(sites, slot).recipe?.output === good) total += workshopHeld[slot]!;
  }
  return total;
}

/**
 * How many living settlers who work hold a job and how many hold none, and how
 * many living settlers are children, from each villager's state, workplace,
 * and mark of a child. A child is in neither of the first two counts.
 */
export function jobCounts(
  orders: Orders,
  states: Uint8Array,
  workplaces: Int16Array,
  children: Uint8Array,
): { readonly withJob: number; readonly withoutJob: number; readonly children: number } {
  let withJob = 0;
  let withoutJob = 0;
  let young = 0;
  for (let id = 0; id < states.length; id++) {
    if (states[id] === VillagerState.Dead) continue;
    if (children[id] === 1) young++;
    else if (jobAt(orders.sites, workplaces[id]!) === Job.None) withoutJob++;
    else withJob++;
  }
  return { withJob, withoutJob, children: young };
}

/** The units of each good on the stockpile tiles of a map. A stockpile takes no stored good, so one lying on it is not counted. */
export function stockpileTotals(map: TileMap, claims: Uint8Array): Record<Good, number> {
  const totals: Record<Good, number> = { [Good.None]: 0, [Good.Log]: 0, [Good.Stone]: 0, [Good.Food]: 0, [Good.Firewood]: 0, [Good.Hide]: 0, [Good.Clothing]: 0, [Good.Spear]: 0 };
  for (let tile = 0; tile < claims.length; tile++) {
    if (claims[tile] === Claim.Stockpile && stockpiled(map.stackGood[tile] as Good)) totals[map.stackGood[tile] as Good] += map.stackSize[tile]!;
  }
  return totals;
}

/**
 * The panel that shows how much of each good the stockpiles hold, from the
 * main thread's copy of the map and the orders. From the newest frame it shows
 * the food in barns and at the camp as one total, the food in homes as another,
 * the firewood in woodsheds and at the camp as one total, the firewood in
 * homes as another, the spears in the spearmaker's huts, the settlers with and
 * without a job, the children, the finished palisade segments while one
 * stands, the gates among them while one stands, and the levied men while the
 * levy stands.
 */
export function mountStockpiles(root: HTMLElement, map: TileMap, orders: Orders) {
  const panel = document.createElement('section');
  panel.className = 'stockpiles';
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-label', 'Stockpiles');
  const title = document.createElement('p');
  title.className = 'stockpiles-title';
  title.textContent = 'Stockpiles';
  const list = document.createElement('dl');
  const row = ({ label }: { readonly label: string }) => {
    const name = document.createElement('dt');
    name.textContent = label;
    const value = document.createElement('dd');
    list.append(name, value);
    return value;
  };
  const values = SHOWN.map(row);
  const foodValues = FOOD_SHOWN.map(row);
  const firewoodValues = FIREWOOD_SHOWN.map(row);
  const madeValues = MADE_SHOWN.map(row);
  const [withJob, withoutJob, children] = JOBS_SHOWN.map(row);
  const segments = row(PALISADE_SHOWN);
  const segmentsName = segments.previousElementSibling as HTMLElement;
  const gates = row(GATES_SHOWN);
  const gatesName = gates.previousElementSibling as HTMLElement;
  const levied = row(LEVY_SHOWN);
  const leviedName = levied.previousElementSibling as HTMLElement;
  panel.append(title, list);
  root.append(panel);

  const setText = (node: HTMLElement, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };
  const show = () => {
    const totals = stockpileTotals(map, orders.claims);
    SHOWN.forEach(({ good }, index) => setText(values[index]!, String(totals[good])));
  };
  const showSegments = () => {
    const count = palisadeCounts(orders);
    segmentsName.hidden = segments.hidden = count.segments === 0;
    setText(segments, String(count.segments));
    gatesName.hidden = gates.hidden = count.gates === 0;
    setText(gates, String(count.gates));
  };
  showSegments();
  show();
  const showStores = ({ storeFood, storeFirewood, workshopHeld }: SimFrame) => {
    const totals = storeTotals(orders, storeFood);
    FOOD_SHOWN.forEach(({ kind }, index) => setText(foodValues[index]!, String(totals[kind])));
    const firewood = storeTotals(orders, storeFirewood);
    FIREWOOD_SHOWN.forEach(({ kinds }, index) => setText(firewoodValues[index]!, String(kinds.reduce((sum: number, kind) => sum + firewood[kind], 0))));
    MADE_SHOWN.forEach(({ good }, index) => setText(madeValues[index]!, String(workshopTotal(orders, workshopHeld, good))));
  };

  const showJobs = (frame: SimFrame) => {
    const counts = jobCounts(orders, frame.states, frame.workplaces, frame.children);
    setText(withJob!, String(counts.withJob));
    setText(withoutJob!, String(counts.withoutJob));
    setText(children!, String(counts.children));
    leviedName.hidden = levied.hidden = !frame.levyStands;
    setText(levied, String(frame.levyMen));
  };

  return {
    /** Takes in a frame from the worker, after the world has applied its tile and order changes. */
    heard(data: SimFrame) {
      if (data.tiles.length > 0 || data.orders.claims.length > 0) show();
      if (data.orders.sites.length > 0) showSegments();
      showStores(data);
      showJobs(data);
    },
  };
}
