import { AIRCRAFT } from '@mach/shared';
import type { UiCue } from '../core/types';
import { CONTROL_BINDINGS } from '../core/Input';
import { CHEVRON_L, CHEVRON_R, flag, h, svg, wordmark } from './dom';
import { group, speedIn } from './format';
import { ROSTER } from './Hangar';
import {
  OFFLINE, OPEN_ROOM, generateRoomCode, normalizeCallsign, normalizeRoomCode, recallPilot,
  type FlightPlan, type SessionAdapter,
} from './session';
import { getSettings, onSettings, updateSettings, type QualityLevel, type Settings, type SpeedUnit } from './settings';

export type MenuScreen = 'title' | 'hangar' | 'launch' | 'flight' | 'pause';

export type FlightMode = 'sandbox' | 'practice' | 'clash' | 'arena' | 'warmup';
export interface MenuHost {
  session: SessionAdapter;
  cue(cue: UiCue): void;
  /** The menu moved between title and hangar, or picked another aircraft. */
  stage(screen: 'title' | 'hangar', aircraftIndex: number): void;
  launch(plan: FlightPlan, mode: FlightMode, friends: boolean): void;
  clashInvite(): string;
  inLobby(): boolean;
  resume(): void;
  leave(): void;
}

const QUALITY: [QualityLevel, string][] = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
const UNITS: [SpeedUnit, string][] = [['kmh', 'km/h'], ['kts', 'Knots'], ['mach', 'Mach']];
const QUALITY_NOTES: Record<QualityLevel, string> = {
  low: 'For integrated graphics and older laptops.',
  medium: 'For laptops with a dedicated GPU.',
  high: 'The intended look on a desktop GPU.',
  ultra: 'Everything on. For high-end desktop GPUs.',
};

const pct = (v: number) => `${Math.round(v * 100)}`;

/** All DOM outside the flight symbology: title, hangar, launch readout, settings and pause. */
export class Menu {
  screen: MenuScreen = 'title';
  private root: HTMLElement;
  private screens = {} as Record<'title' | 'hangar' | 'pause', HTMLElement>;
  private scrim = h('div.scrim');
  private sheet!: HTMLElement;
  private launchEl!: HTMLElement;
  private launchSteps: HTMLElement[] = [];
  private launchTrack!: HTMLElement;
  private sheetOpen = false;
  private index = 0;
  private plan: FlightPlan;
  private privateCode: string;
  private isPrivate: boolean;
  private mode: FlightMode = 'sandbox';
  private refreshers: (() => void)[] = [];
  private craft!: { index: HTMLElement; name: HTMLElement; role: HTMLElement; swap: HTMLElement; rows: { value: HTMLElement; unit: HTMLElement; bar: HTMLElement }[]; picks: HTMLButtonElement[] };
  private nameInput!: HTMLInputElement;
  private codeInput!: HTMLInputElement;
  private copyBtn!: HTMLButtonElement;
  private launchBtn!: HTMLButtonElement;
  private swapTimer = 0;
  private link = h('div.link.label', { role: 'status' });

  constructor(parent: HTMLElement, private host: MenuHost) {
    this.root = parent;
    const active = host.session.active();
    const recalled = recallPilot();
    const invited = host.session.invited();
    // An invite link decides the room; the pilot's own last callsign and aircraft still apply.
    this.plan = {
      name: normalizeCallsign(active.name === 'PILOT' ? recalled.name ?? '' : active.name),
      aircraft: active.aircraft === 'phantom' && recalled.aircraft ? recalled.aircraft : active.aircraft,
      room: active.room,
      bots: active.bots,
    };
    this.isPrivate = active.room !== OPEN_ROOM;
    this.privateCode = this.isPrivate ? normalizeRoomCode(active.room) || generateRoomCode() : generateRoomCode();
    this.index = Math.max(0, ROSTER.indexOf(this.plan.aircraft));

    parent.append(this.link);
    host.session.onChange(() => this.renderLink());
    window.setInterval(() => this.renderLink(), 1000); // ping moves without a change event
    parent.append(this.scrim, this.buildTitle(invited), this.buildHangar(invited), this.buildLaunch(), this.buildPause(), this.buildSheet());
    onSettings(() => this.refreshers.forEach((fn) => fn()));
    this.refreshers.push(() => this.renderCraft(0));
    this.renderCraft(0);
    this.renderFlight();
  }

  get aircraftIndex() { return this.index; }
  get settingsOpen() { return this.sheetOpen; }

  // ---------------------------------------------------------------- screens

  show(screen: MenuScreen) {
    this.screen = screen;
    for (const [name, el] of Object.entries(this.screens)) {
      const on = name === screen;
      if (on) {
        flag(el, 'on', true);
        // Next frame, so the entrance transitions run from their start state.
        requestAnimationFrame(() => requestAnimationFrame(() => flag(el, 'live', this.screen === name)));
      } else if (el.hasAttribute('data-on')) {
        flag(el, 'live', false);
        window.setTimeout(() => { if (this.screen !== name) flag(el, 'on', false); }, 420);
      }
    }
    flag(this.scrim, 'on', screen === 'title' || screen === 'hangar');
    flag(this.launchEl, 'on', screen === 'launch');
    if (screen !== 'pause' && screen !== 'title' && screen !== 'hangar') this.closeSettings();
    this.renderLink();
  }

  private button(cls: string, label: string | Node, onclick: () => void, attrs: Record<string, string> = {}) {
    return h(`button.${cls}` as 'button', {
      type: 'button', ...attrs,
      onclick: () => onclick(),
      onpointerenter: () => this.host.cue('hover'),
    }, label);
  }

  private topbar(withMark: boolean) {
    const mark = wordmark(15);
    mark.classList.add('mark');
    return h('div.topbar.rise', withMark ? mark : h('span'), this.button('textbtn', 'Settings', () => this.openSettings()));
  }

  private buildTitle(invited: boolean) {
    const enter = this.button('primary', '', () => this.startDefault());
    const params = new URLSearchParams(location.search);
    const clashInvite = !OFFLINE && params.has('clash');
    const arena = !clashInvite || params.has('arena');
    enter.append(h('span', invited ? 'Join flight' : clashInvite ? 'Join fight' : 'Breakaway'), h('span.key', 'Enter'));
    const lede = h('p.lede.rise', { style: '--i:6' });
    if (invited) lede.append('You have been invited to flight ', h('b.num', this.plan.room), '. Pick an aircraft and launch to join.');
    else lede.append(OFFLINE ? 'You against three AI rivals. ' : clashInvite ? 'Your flight is waiting. ' : 'Four jets. Up to three human pilots. ',
      arena ? 'Fly anywhere. ' : 'Take two signals and cross the summit alive. ',h('b','Highest score wins. '),
      h('br'), 'Steer with ',h('b','mouse or WASD'),arena ? ' or hold ' : '.',arena ? h('b','F to chase.') : '',
      ' Fire with ',h('b','click or Space'),'.');
    const el = h('section.screen.title',
      this.topbar(false),
      h('div.block', wordmark(9), lede, h('div.actions.rise', { style: '--i:8' }, enter,
        !invited && !clashInvite && this.button('learn', 'Learn to play  ·  1v1', () => { this.mode = 'warmup'; this.commit(); })),
        h('div.modes.rise', { style: '--i:9' },
        !OFFLINE && !invited && this.button('textbtn', 'Host friends', () => { this.mode = 'arena'; this.commit(true); }),
        !invited && !clashInvite && this.button('textbtn', 'Last Light · Race', () => { this.mode = 'clash'; this.commit(); }),
        !invited && this.button('textbtn', 'Ring practice', () => { this.mode = 'practice'; this.commit(); }),
        !invited && this.button('textbtn', 'Hangar', () => this.toHangar()))),
      h('div.foot.label.rise', { style: '--i:10' }, 'Sound on. Headphones recommended.'),
    );
    this.screens.title = el;
    return el;
  }

  private buildHangar(invited: boolean) {
    // Aircraft.
    const index = h('span.num');
    const name = h('span');
    const role = h('div.role');
    const swap = h('div.swap', h('h2', name), role);
    const rowDefs = ['Top speed', 'Roll rate', 'Acceleration', 'Hull'];
    const rows = rowDefs.map((label) => {
      const value = h('span');
      const unit = h('span.unit');
      const bar = h('i.bar');
      return { value, unit, bar, li: h('li', h('span.label', label), h('span.num', value, unit), bar) };
    });
    const picks = ROSTER.map((id, i) => this.button('pick', AIRCRAFT[id].name, () => this.pick(i), { 'aria-pressed': 'false' }));
    const prev = this.button('step', svg(CHEVRON_L), () => this.pick(this.index - 1), { 'aria-label': 'Previous aircraft' });
    const next = this.button('step', svg(CHEVRON_R), () => this.pick(this.index + 1), { 'aria-label': 'Next aircraft' });
    this.craft = { index, name, role, swap, rows, picks };
    const craft = h('div.craft',
      h('div.index.rise', { style: '--i:1' }, h('span.label', 'Aircraft'), index),
      h('div.rise', { style: '--i:2' }, swap),
      h('ul.specs.rise', { style: '--i:3' }, ...rows.map((r) => r.li)),
      h('div.roster.rise', { style: '--i:4' }, ...picks, prev, next),
    );

    // Flight.
    this.nameInput = h('input', {
      type: 'text', maxlength: 14, placeholder: 'Your callsign', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Callsign', value: this.plan.name,
      oninput: () => { this.plan.name = normalizeCallsign(this.nameInput.value); this.renderFlight(); },
      onblur: () => { this.nameInput.value = this.plan.name; },
    });
    const seg = h('div.seg',
      this.button('', 'Open sky', () => this.setPrivate(false), { 'aria-pressed': 'false' }),
      this.button('', 'Private', () => this.setPrivate(true), { 'aria-pressed': 'false' }),
    );
    const hint = h('p.hint');
    this.codeInput = h('input', {
      type: 'text', maxlength: 8, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Flight code', value: this.privateCode,
      oninput: () => { this.privateCode = normalizeRoomCode(this.codeInput.value); this.codeInput.value = this.privateCode; this.renderFlight(); },
      onfocus: () => this.codeInput.select(),
    });
    this.copyBtn = this.button('textbtn', 'Copy invite link', () => void this.copyInvite(this.copyBtn));
    const priv = h('div.private', h('span.label', 'Flight code'), h('div.code-row', this.codeInput, this.copyBtn));
    const opponents = [0, 1, 2, 3].map((count) => this.button('', count ? String(count) : 'Off', () => {
      this.plan.bots = count;
      this.host.cue('toggle');
      this.renderFlight();
    }));
    const botLabel = OFFLINE ? 'AI opponents' : 'AI opponents · new rooms';
    this.launchBtn = this.button('primary', '', () => this.commit());
    this.launchBtn.append(h('span', 'Launch'), h('span.key', 'Enter'));
    const flight = h('div.flight',
      h('label.field.rise', { style: '--i:3' }, h('span.label', 'Callsign'), this.nameInput),
      !OFFLINE && h('div.field.rise', { style: '--i:4' }, h('span.label', invited ? 'Flight' : 'Sky'), seg, hint, priv),
      h('div.field.rise', { style: '--i:4' }, h('span.label', botLabel),
        h('div.seg', { role: 'group', 'aria-label': botLabel }, ...opponents)),
      h('div.rise', { style: '--i:5' }, this.launchBtn),
    );
    this.refreshers.push(() => {
      opponents.forEach((b, i) => b.setAttribute('aria-pressed', String(this.plan.bots === i)));
      const [open, closed] = Array.from(seg.children);
      open.setAttribute('aria-pressed', String(!this.isPrivate));
      closed.setAttribute('aria-pressed', String(this.isPrivate));
      flag(priv, 'on', this.isPrivate);
      hint.textContent = this.isPrivate
        ? 'Share the link or enter a friend’s code. Up to three pilots.'
        : 'Join whoever is flying. The first pilot sets the AI count.';
    });

    const el = h('section.screen.hangar', this.topbar(true), craft, flight);
    this.screens.hangar = el;
    return el;
  }

  private buildLaunch() {
    this.launchSteps = ['Power', 'Engines', 'Catapult'].map((s) => h('span.label', s));
    this.launchTrack = h('div.track', h('i'));
    const who = h('span.who');
    this.refreshers.push(() => { who.textContent = `${AIRCRAFT[this.plan.aircraft].name}  /  ${this.plan.name || 'PILOT'}`; });
    this.launchEl = h('div.launch', h('div.row', who, h('div.steps', ...this.launchSteps)), this.launchTrack);
    return this.launchEl;
  }

  /** One line of connection state, shown from launch onwards. */
  private renderLink() {
    if (this.mode !== 'sandbox') {
      this.link.textContent = this.mode === 'practice' ? 'Canyon Run   /   Arrows to steer   /   Shift to boost'
        : this.mode === 'warmup' ? 'Warm-up   /   Solo   /   Take down Ember'
        : this.mode === 'arena' ? 'Breakaway   /   Free for all   /   78 seconds'
        : 'Last Light   /   Take the relays   /   Reach the uplink';
      if (this.mode !== 'practice') this.refreshInvite();
      flag(this.link, 'on', this.screen === 'launch');
      return;
    }
    const st = this.host.session.status();
    const room = this.host.session.active().room;
    const sky = room === OPEN_ROOM ? 'Open sky' : `Flight ${st.room || room}`;
    const joining = `Joining ${sky.toLowerCase()}`;
    // The room is joined at take-off, and its roster arrives a moment after the connection does.
    const text = st.state === 'connected' ? (st.pilots.length === 0 ? joining
        : `${sky}  /  ${st.pilots.length} ${st.pilots.length === 1 ? 'pilot' : 'pilots'}${st.ping > 0 ? `  /  ${st.ping} ms` : ''}`)
      : st.state === 'waking' ? 'Server waking, about a minute. Flying solo until then'
      : st.state === 'connecting' ? joining
      : st.state === 'reconnecting' ? 'Link lost. Reconnecting'
      : st.error ? `${st.error}. Flying solo`
      : this.screen === 'launch' ? `${sky}  /  joins at take-off` : 'Flying solo';
    this.link.textContent = OFFLINE ? (this.plan.bots ? 'Offline  /  Wingman HALO' : 'Offline  /  Free flight') : text;
    flag(this.link, 'warn', st.state === 'waking' || st.state === 'reconnecting' || (st.state === 'offline' && st.error !== ''));
    flag(this.link, 'on', this.screen === 'launch' || this.screen === 'flight' || this.screen === 'pause');
  }

  /** Drives the launch readout: `step` 0 power, 1 engines, 2 catapult; `progress` 0..1. */
  setLaunch(step: number, progress: number) {
    this.launchSteps.forEach((el, i) => { flag(el, 'on', i < step); flag(el, 'now', i === step); });
    this.launchTrack.style.setProperty('--p', progress.toFixed(3));
  }

  enterBreakaway() {
    this.mode='arena';
    this.renderLink();
  }

  private refreshInvite = () => {};
  private buildPause() {
    const item = (label: string, key: string, fn: () => void) => {
      const b = this.button('', '', fn);
      b.append(h('span', label), h('span.num', key));
      return b;
    };
    const copy = item('Copy invite link', '', () => void this.copyInvite(copy.firstElementChild as HTMLElement, 'Copy invite link'));
    const hint = h('p.hint.rise', { style: '--i:2' });
    this.refreshInvite = () => {
      copy.hidden = this.mode === 'practice' || (this.mode !== 'sandbox' && !this.host.clashInvite());
      hint.textContent = this.host.inLobby() ? 'Send this link to up to two friends. Resume to see who joined. The host presses Enter to begin.'
        : this.mode === 'practice' ? 'Run paused. Steer with arrows or WASD. Shift boosts, X slows down. Press R in flight to start over.'
        : this.mode === 'warmup' ? 'Hold F to chase Ember. Fire with click or Space on amber brackets. G drops flares. R retries. H switches between warm-up and Ace Duel. Enter starts Breakaway.'
        : this.mode === 'arena' ? `${this.host.clashInvite() ? 'Live match continues.' : 'Breakaway.'} Red arc points to your attacker. Hold F to chase, release to steer. Hold Space on amber brackets. Q / E rolls, X tightens turns. Hold T + 1–8 to pin. Hits +10, downs +100, SOS +180. Chain passages: +125, +250, then +375.`
        : this.mode === 'clash' ? `${this.host.clashInvite() ? 'Live match continues.' : 'Last Light.'} +10 per hit, +100 per takedown, +45 every two seconds in front. Close pass +65 and one boost bar. First to a relay +120. First to the uplink +300. Cross alive to qualify.`
        : 'The sky does not stop while you are here. Your aircraft holds its last heading.';
    };
    this.refreshers.push(this.refreshInvite);
    const el = h('section.screen.pause',
      h('div.col',
        h('h2.rise', 'Holding'),
        h('div.list.rise', { style: '--i:1' },
          item('Resume', 'Esc', () => this.host.resume()),
          item('Settings', '', () => this.openSettings()),
          !OFFLINE && copy,
          item('Return to hangar', '', () => this.host.leave()),
        ),
        hint,
      ),
    );
    this.screens.pause = el;
    return el;
  }

  // ---------------------------------------------------------------- hangar behaviour

  private toHangar() {
    this.host.cue('select');
    this.show('hangar');
    this.host.stage('hangar', this.index);
  }

  private toTitle() {
    this.host.cue('back');
    this.show('title');
    this.host.stage('title', this.index);
  }

  private pick(i: number) {
    const n = ROSTER.length;
    const next = ((i % n) + n) % n;
    if (next === this.index) return;
    const dir = i > this.index ? 1 : -1;
    this.index = next;
    this.plan.aircraft = ROSTER[next];
    this.host.cue('aircraft');
    this.host.stage('hangar', next);
    this.renderFlight();
    this.renderCraft(dir);
  }

  private renderCraft(dir: number) {
    const c = this.craft;
    const spec = AIRCRAFT[ROSTER[this.index]];
    const apply = () => {
      const max = (f: (id: (typeof ROSTER)[number]) => number) => Math.max(...ROSTER.map(f));
      const speed = speedIn(spec.boostSpeed, getSettings().hud.speedUnit);
      const values: [string, string, number][] = [
        [speed.value, speed.unit.toLowerCase(), spec.boostSpeed / max((id) => AIRCRAFT[id].boostSpeed)],
        [group((spec.rollRate * 180) / Math.PI), '°/s', spec.rollRate / max((id) => AIRCRAFT[id].rollRate)],
        [group(spec.boostAccel), 'm/s²', spec.boostAccel / max((id) => AIRCRAFT[id].boostAccel)],
        [group(spec.hp), '', spec.hp / max((id) => AIRCRAFT[id].hp)],
      ];
      c.index.textContent = `${String(this.index + 1).padStart(2, '0')} / ${String(ROSTER.length).padStart(2, '0')}`;
      c.name.textContent = spec.name;
      c.role.textContent = spec.role;
      c.rows.forEach((row, i) => {
        row.value.textContent = values[i][0];
        row.unit.textContent = values[i][1];
        row.bar.style.setProperty('--v', values[i][2].toFixed(3));
      });
      c.picks.forEach((b, i) => b.setAttribute('aria-pressed', String(i === this.index)));
    };
    window.clearTimeout(this.swapTimer);
    if (!dir) {
      c.swap.removeAttribute('data-out');
      return apply();
    }
    // Old name slides out towards where the camera came from; the new one settles in.
    c.swap.setAttribute('data-out', dir > 0 ? 'l' : 'r');
    this.swapTimer = window.setTimeout(() => {
      apply();
      c.swap.setAttribute('data-out', dir > 0 ? 'r' : 'l');
      void c.swap.offsetWidth;
      c.swap.removeAttribute('data-out');
    }, 130);
  }

  private setPrivate(on: boolean) {
    if (this.isPrivate === on) return;
    this.isPrivate = on;
    this.host.cue('toggle');
    this.renderFlight();
  }

  private renderFlight() {
    this.plan.room = this.isPrivate ? this.privateCode : OPEN_ROOM;
    // 'OPEN' names the public sky, so it cannot be a private code.
    const codeOk = !this.isPrivate || (this.privateCode.length >= 3 && this.privateCode !== OPEN_ROOM.toUpperCase());
    this.launchBtn.disabled = !codeOk;
    this.copyBtn.style.visibility = codeOk ? 'visible' : 'hidden';
    this.refreshers.forEach((fn) => fn());
  }

  private async copyInvite(labelEl: HTMLElement, restore = 'Copy invite link') {
    // In the hangar nothing is joined yet, so the link is built from the code on screen.
    const url = this.mode === 'clash' || this.mode === 'arena' ? this.host.clashInvite()
      : this.screen === 'pause' ? this.host.session.inviteUrl(this.host.session.active().room)
      : `${location.origin}${location.pathname}?room=${encodeURIComponent(this.plan.room)}&bots=${this.plan.bots}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      // Clipboard API needs focus and a secure context; fall back to a selection copy.
      const t = h('input', { value: url, style: 'position:fixed;opacity:0' });
      document.body.append(t);
      t.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      t.remove();
    }
    this.host.cue(ok ? 'select' : 'deny');
    labelEl.textContent = ok ? 'Link copied' : url;
    window.setTimeout(() => { labelEl.textContent = restore; }, ok ? 1800 : 6000);
  }

  private startDefault() {
    if (this.host.session.invited()) return this.toHangar();
    const params = new URLSearchParams(location.search);
    this.mode = !OFFLINE && params.has('clash') && !params.has('arena') ? 'clash' : 'arena';
    this.commit();
  }

  private commit(friends = false) {
    if (this.launchBtn.disabled) return this.host.cue('deny');
    this.plan.name = normalizeCallsign(this.nameInput.value) || 'PILOT';
    this.nameInput.blur();
    this.codeInput.blur();
    this.refreshers.forEach((fn) => fn());
    this.host.launch({ ...this.plan }, this.mode, friends);
  }

  /** Keyboard for every screen. Returns true when the key was used. */
  key(e: KeyboardEvent): boolean {
    const typing = e.target instanceof HTMLInputElement;
    if (e.code === 'Escape') {
      if (typing) return (e.target as HTMLInputElement).blur(), true;
      if (this.sheetOpen) return this.closeSettings(), true;
      if (this.screen === 'hangar') return this.toTitle(), true;
      if (this.screen === 'pause') return this.host.resume(), true;
      return false;
    }
    if (this.sheetOpen) return false;
    if (this.screen === 'title' && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space')) return this.startDefault(), true;
    if (this.screen === 'title' && e.code === 'KeyH') return this.toHangar(), true;
    if (this.screen === 'hangar') {
      if (e.code === 'Enter' || e.code === 'NumpadEnter') return this.commit(), true;
      if (typing) return false;
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') return this.pick(this.index - 1), true;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') return this.pick(this.index + 1), true;
    }
    return false;
  }

  // ---------------------------------------------------------------- settings

  openSettings() {
    if (this.sheetOpen) return;
    this.sheetOpen = true;
    this.host.cue('open');
    flag(this.sheet, 'on', true);
  }

  closeSettings() {
    if (!this.sheetOpen) return;
    this.sheetOpen = false;
    this.host.cue('close');
    flag(this.sheet, 'on', false);
  }

  private buildSheet() {
    const panes: Record<string, HTMLElement> = {
      Graphics: h('div.pane',
        this.segOpt('Quality', QUALITY, (s) => s.graphics.quality, (s, v) => { s.graphics.quality = v; }, (s) => QUALITY_NOTES[s.graphics.quality]),
        this.sliderOpt('Render resolution', (s) => s.graphics.renderScale, (s, v) => { s.graphics.renderScale = v; }, 0.5, 1, 0.05, (v) => `${pct(v)} %`,
          'Lower this first if the frame rate drops. The interface stays sharp at any value.'),
      ),
      Audio: h('div.pane',
        this.sliderOpt('Master', (s) => s.audio.master, (s, v) => { s.audio.master = v; }),
        this.sliderOpt('Engine and airframe', (s) => s.audio.engine, (s, v) => { s.audio.engine = v; }),
        this.sliderOpt('Weapons and world', (s) => s.audio.effects, (s, v) => { s.audio.effects = v; }),
        this.sliderOpt('Music', (s) => s.audio.music, (s, v) => { s.audio.music = v; }),
        this.sliderOpt('Interface and warnings', (s) => s.audio.interface, (s, v) => { s.audio.interface = v; }),
        this.segOpt<boolean>('Spatial audio', [[true, 'Binaural'], [false, 'Stereo']], (s) => s.audio.spatial, (s, v) => { s.audio.spatial = v; },
          () => 'Binaural places other aircraft and weapons around your head. Use stereo on speakers.'),
      ),
      Controls: h('div.pane',
        h('div.opt', 'Breakaway and Last Light: steer with the mouse, WASD or left stick. Up climbs. Shift / RT boosts, X / LT brakes, Q or E / bumpers roll. Click or Space / A fires, M / B launches a missile, G / X drops flares. In Breakaway, hold F / left stick click to chase. Hold T / View for the map, then press 1–8 / D-pad left or right to pin. The table below is for free flight.'),
        this.segOpt<boolean>('Free flight stick', [[false, 'Normal'], [true, 'Inverted']], (s) => s.controls.invertPitch, (s, v) => { s.controls.invertPitch = v; },
          (s) => (s.controls.invertPitch ? 'W or stick forward pulls the nose up; S pushes it down.' : 'S or stick back pulls the nose up; W pushes it down.')),
        this.segOpt<boolean>('Mouse aim', [[false, 'Forward is up'], [true, 'Back is up']], (s) => s.controls.invertMouseY, (s, v) => { s.controls.invertMouseY = v; },
          () => 'Center the mouse to level out in Breakaway. In free flight only, click to capture the pointer and press Esc to release it.'),
        this.sliderOpt('Mouse sensitivity', (s) => s.controls.mouseSensitivity, (s, v) => { s.controls.mouseSensitivity = v; }, 0.0008, 0.005, 0.0002, (v) => (v / 0.0022).toFixed(1) + ' x'),
        this.sliderOpt('Gamepad dead zone', (s) => s.controls.gamepadDeadzone, (s, v) => { s.controls.gamepadDeadzone = v; }, 0.04, 0.3, 0.02),
        this.sliderOpt('Camera shake', (s) => s.controls.cameraShake, (s, v) => { s.controls.cameraShake = v; }),
        h('div.opt',
          h('ul.keys',
            h('li.head', h('span', 'Action'), h('span', 'Keyboard and mouse'), h('span', 'Gamepad')),
            ...[...CONTROL_BINDINGS, { action: 'Pause and settings', keyboard: 'Esc', gamepad: '' }].map((b) =>
              h('li', h('span', b.action), h('span.k', b.keyboard.replace(/\s{2,}/g, ' ')), h('span.k', b.gamepad || '–'))),
          ),
        ),
      ),
      Display: h('div.pane',
        this.segOpt('Speed', UNITS, (s) => s.hud.speedUnit, (s, v) => { s.hud.speedUnit = v; }),
        this.sliderOpt('Symbology brightness', (s) => s.hud.brightness, (s, v) => { s.hud.brightness = v; }, 0.5, 1, 0.05),
        this.segOpt<boolean>('Radar', [[true, 'On'], [false, 'Off']], (s) => s.hud.radar, (s, v) => { s.hud.radar = v; }),
        this.segOpt<boolean>('Pilot names', [[true, 'On'], [false, 'Off']], (s) => s.hud.names, (s, v) => { s.hud.names = v; }),
      ),
      About: h('div.pane', h('div.credits.opt',
        h('p', 'MACH is free and open source. Everything in it is original or under a free licence.'),
        h('p', 'Type: Archivo and Saira by Omnibus-Type, and B612 Mono, the cockpit typeface commissioned by Airbus. All SIL Open Font License 1.1. Sound: synthesised in the browser, layered with CC0 recordings from Freesound.'),
        h('p', OFFLINE ? 'Asset credits and licences are included with the offline edition.' : 'Asset credits and licences are listed in assets/manifest.json.'),
      )),
    };
    const tabs = Object.keys(panes).map((name, i) => {
      const b = this.button('', name, () => select(i), { role: 'tab', 'aria-selected': 'false' });
      return b;
    });
    const select = (i: number) => {
      tabs.forEach((t, k) => t.setAttribute('aria-selected', String(k === i)));
      Object.values(panes).forEach((p, k) => flag(p, 'on', k === i));
      this.host.cue('toggle');
    };
    tabs[0].setAttribute('aria-selected', 'true');
    flag(panes.Graphics, 'on', true);
    this.sheet = h('aside.sheet', { 'aria-label': 'Settings' },
      h('header', h('h3', 'Settings'), this.button('textbtn', 'Close', () => this.closeSettings())),
      h('div.tabs', { role: 'tablist' }, ...tabs),
      ...Object.values(panes),
    );
    return this.sheet;
  }

  private sliderOpt(name: string, get: (s: Settings) => number, set: (s: Settings, v: number) => void, min = 0, max = 1, step = 0.05, fmt: (v: number) => string = pct, note?: string) {
    const val = h('span.val');
    const slider = h('div.slider', { role: 'slider', tabindex: 0, 'aria-label': name, 'aria-valuemin': min, 'aria-valuemax': max }, h('i'), h('b'));
    const render = () => {
      const v = get(getSettings());
      slider.style.setProperty('--v', ((v - min) / (max - min)).toFixed(4));
      slider.setAttribute('aria-valuenow', v.toFixed(2));
      val.textContent = fmt(v);
    };
    const commit = (v: number) => {
      const snapped = Math.min(max, Math.max(min, Math.round(v / step) * step));
      if (Math.abs(snapped - get(getSettings())) < 1e-6) return;
      updateSettings((s) => set(s, snapped));
      this.host.cue('adjust');
    };
    const fromPointer = (e: PointerEvent) => {
      const r = slider.getBoundingClientRect();
      commit(min + ((e.clientX - r.left) / r.width) * (max - min));
    };
    slider.addEventListener('pointerdown', (e) => { slider.setPointerCapture(e.pointerId); fromPointer(e); });
    slider.addEventListener('pointermove', (e) => { if (slider.hasPointerCapture(e.pointerId)) fromPointer(e); });
    slider.addEventListener('keydown', (e) => {
      const d = e.code === 'ArrowRight' || e.code === 'ArrowUp' ? 1 : e.code === 'ArrowLeft' || e.code === 'ArrowDown' ? -1 : 0;
      if (d) commit(get(getSettings()) + d * step);
    });
    this.refreshers.push(render);
    render();
    return h('div.opt', h('div.head', h('span.name', name), val), slider, note ? h('p.note', note) : null);
  }

  private segOpt<T>(name: string, options: [T, string][], get: (s: Settings) => T, set: (s: Settings, v: T) => void, note?: (s: Settings) => string) {
    const buttons = options.map(([value, label]) => this.button('', label, () => {
      if (get(getSettings()) === value) return;
      updateSettings((s) => set(s, value));
      this.host.cue('toggle');
    }, { 'aria-pressed': 'false' }));
    const noteEl = note ? h('p.note') : null;
    const render = () => {
      const s = getSettings();
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === get(s))));
      if (noteEl && note) noteEl.textContent = note(s);
    };
    this.refreshers.push(render);
    render();
    return h('div.opt', h('div.head', h('span.name', name)), h('div.seg', ...buttons), noteEl);
  }

  dispose() {
    this.root.replaceChildren();
  }
}
