// The WebSocket, with reconnect. On every (re)connect the world is reloaded
// and the chosen adventurer is played again, so a dropped connection resumes.
import { api } from '../api.ts';
import type { WorldStore } from './store.ts';

export class Connection {
  private store: WorldStore;
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | null = null;
  private closedByUs = false;
  onSignedOut: () => void = () => {};

  constructor(store: WorldStore) {
    this.store = store;
  }

  open(): void {
    this.closedByUs = false;
    const ws = new WebSocket(this.store.wsUrl());
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.store.connected = true;
      // Lines said while we were away: the story reloads after the world does.
      this.store.storyFor = null;
      this.store.whatNowFor = null;
      void this.store.load().then(() => {
        if (this.store.myAdvId !== null) this.send({ t: 'play', id: this.store.myAdvId });
      });
      this.store.changed();
    };
    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.store.handle(msg, performance.now());
    };
    ws.onclose = (ev) => {
      this.store.connected = false;
      this.store.changed();
      this.ws = null;
      if (ev.code === 4001) {
        this.onSignedOut();
        return;
      }
      if (this.closedByUs) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      // A refused upgrade looks like any other drop: ask whether we are still signed in.
      void api('GET', 'me').then((r) => {
        if (this.closedByUs) return;
        if (r.status === 401) this.onSignedOut();
        else this.timer = window.setTimeout(() => this.open(), delay);
      });
    };
  }

  send(msg: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    this.closedByUs = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.ws?.close();
  }
}
