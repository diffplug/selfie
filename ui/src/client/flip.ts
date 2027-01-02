// One canvas with both images, and the two ways between them, which need no mode:
//   F        cuts to the other image at once. Rows that came or went glide open or shut, and then every change flashes.
//   Pointer  is the line: the current image to its left and the golden to its right, lined up by gaps. Exactly what differs is lit on
//            the line, and fades where the line has just been.
// It draws only while something's moving. With one image, all there is to do is look closer.
import type { BoundingBox } from "../shared/api.ts";
import { bandHolding, bandsAt, largestOf, linedRows, otherSide, rowsOn, topOn, type Band, type Lineup, type Side } from "../shared/lineup.ts";
import type { Light } from "./differ.worker.ts";
import { GUTTER, type Camera } from "./looking.ts";
import { hatch, lastBands, putRows, smoothFor } from "./painting.ts";

const GLIDE_MS = 300;
const GAPS_MS = 220;
const CAMERA_MS = 320;
const CATCH_UP_MS = 180;
const FLASH_MS = 520;
/** How long the mask takes to fade once the line's gone by. */
const GHOST_MS = 600;
/** The strips along the top and the left: how thick, and how far off the image. */
const STRIP = 5;
const OFF = 3;
/** A change smaller than this flashes as a spot this large, since its own pixels would be missed. */
const SPOT = 26;
/** How far a flash's glow spreads, in device pixels. */
const HALO = 6;
/** More blocks than this that moved aren't flown, since nobody could follow them. */
const MOST_FLOWN = 40;
/** How far the pointer goes after a flip before it's the line again, so a nudge doesn't undo the flip. */
const PICK_UP = 24;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const rowsFor = (side: Side) => (side === "current" ? 1 : 0);
const eased = (t: number) => 1 - (1 - t) ** 3;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A number on its way somewhere, which can be sent elsewhere at any time without a jump. */
class Tween {
  private from: number;
  private start = 0;
  private duration = 0;
  to: number;
  constructor(value: number) {
    this.from = this.to = value;
  }
  send(to: number, duration: number, now: number) {
    this.from = this.at(now);
    this.to = to;
    this.start = now;
    this.duration = calm() ? 0 : duration;
  }
  at(now: number) {
    return this.duration === 0 ? this.to : this.from + (this.to - this.from) * eased(clamp((now - this.start) / this.duration, 0, 1));
  }
  busy(now: number) {
    return this.duration !== 0 && now < this.start + this.duration;
  }
}

interface Laid extends Band {
  /** Where it is at this moment, and how tall. */
  readonly top: number;
  readonly tall: number;
}

/** What's on the canvas. `golden` is whatever the story's own image is set beside, and `current` is that image. */
export interface Showing {
  /** What pair this is, so how it lines up can arrive later without starting over. */
  readonly id: string;
  readonly lineup: Lineup;
  readonly current: HTMLImageElement;
  /** Null with only one image. */
  readonly golden: HTMLImageElement | null;
  /** What lights where they differ, or null where that can't be known. */
  readonly light: ((at: { readonly ratio: number; readonly halo: number; readonly columns: number }) => Promise<Light>) | null;
}

/** Which image a pair is first shown by, and how long until it cuts to the current one, if it does. */
interface Entry {
  readonly side: Side;
  readonly cutAfter: number | null;
}

/** A place on the images once they're lined up, and the page column it was found in. */
export interface Place {
  readonly x: number;
  readonly y: number;
  readonly column: number;
}

/** Long enough on the golden to take it in. */
const ARRIVING: Entry = { side: "golden", cutAfter: 450 };

export class Flip {
  side: Side = "current";
  private showing: Showing | null = null;
  /** The strips have one color, since many changes can share a stretch of them: the largest one's. */
  private stripColor = "#0000";
  private light: (Light & { readonly columns: number }) | null = null;
  /** The latest light asked for, while it's on its way. */
  private asked: symbol | null = null;
  private asking: ReturnType<typeof setTimeout> | undefined;
  private entry: Entry | null = null;
  /** The pointer's drawing on it, so the line's away, and the gaps stay as they were. */
  private held = false;
  /** The pointer isn't the line for now, as while a note's being written about what was drawn. */
  still = false;
  private canvas: HTMLCanvasElement | null = null;
  private camera: Camera = { scale: 1, left: 0, top: 0, columns: 1 };
  private readonly scale = new Tween(1);
  private readonly left = new Tween(0);
  private readonly top = new Tween(0);
  /** 0 with the golden's rows, 1 with the current image's. */
  private readonly rows = new Tween(1);
  /** 1 with a gap wherever only one of them has rows. */
  private readonly gaps = new Tween(0);
  private pointer: number | null = null;
  private readonly lag = new Tween(0);
  private leaving: Tween | null = null;
  private since: { x: number; y: number } | null = null;
  private crossed: number | null = null;
  private landing = false;
  private flash = -Infinity;
  /** When the line was last at each column of the viewport. */
  private passed = new Float64Array(0);
  private moved = -Infinity;
  private readonly layer = document.createElement("canvas");
  private readonly fade = document.createElement("canvas");
  private drawn = 0;
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  /** What the last frame had everything placed by. */
  private placing: readonly unknown[] = [];
  private readonly sides = new Set<() => void>();
  private readonly frames = new Set<() => void>();

  readonly onSide = (hear: () => void) => {
    this.sides.add(hear);
    return () => void this.sides.delete(hear);
  };

  /** Hears each frame that puts the images anywhere new, for whatever's laid over them. */
  readonly onFrame = (hear: () => void) => {
    this.frames.add(hear);
    return () => void this.frames.delete(hear);
  };
  readonly frameDrawn = () => this.frame;

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.wake();
    return () => {
      cancelAnimationFrame(this.raf);
      this.untime();
      this.raf = 0;
      this.canvas = null;
      this.showing = null;
      // It was for a pair that never came.
      this.entry = null;
      this.dropLight();
    };
  }

  /** Nothing to show for now, so one story's image is never up under another's name. */
  clear() {
    this.untime();
    this.showing = null;
    this.dropLight();
    this.canvas?.getContext("2d")!.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** How the next pair shown begins. */
  enter(entry: Entry) {
    this.entry = entry;
  }

  show(showing: Showing, camera: Camera) {
    const same = this.showing?.id === showing.id;
    this.showing = showing;
    this.stripColor = largestOf(showing.lineup.changes)?.color ?? "#0000";
    this.dropLight();
    this.look(camera, false);
    this.askForLight(0);
    if (same) return;
    this.held = false;
    const { side, cutAfter } = showing.golden === null ? { side: "current" as const, cutAfter: null } : (this.entry ?? ARRIVING);
    this.entry = null;
    this.rest(side);
    if (cutAfter !== null) this.time(cutAfter);
    this.wake();
  }

  look(camera: Camera, glide: boolean) {
    const now = performance.now();
    const ms = glide && camera.columns === this.camera.columns ? CAMERA_MS : 0;
    const rescaled = camera.scale !== this.camera.scale || camera.columns !== this.camera.columns;
    this.camera = camera;
    this.scale.send(camera.scale, ms, now);
    this.left.send(camera.left, ms, now);
    this.top.send(camera.top, ms, now);
    // Not while it's zooming, since a long page's light takes a moment.
    if (rescaled) this.askForLight(CAMERA_MS + 20);
    this.wake();
  }

  /** Cuts to a side, by default the other one. */
  go(to: Side = otherSide(this.side)) {
    if (this.showing === null || this.showing.golden === null) return;
    this.untime();
    const now = performance.now();
    if (this.pointer !== null || this.leaving !== null) this.rows.send(rowsFor(to), 0, now);
    else this.rows.send(rowsFor(to), this.glides ? GLIDE_MS : 0, now);
    this.letGo(now);
    this.landing = true;
    this.forget();
    this.flash = -Infinity;
    this.setSide(to);
    this.wake();
  }

  /** Stands on a side, and then cuts to the other after a moment to take it in. */
  arrive(after: number) {
    if (this.showing?.golden == null) return;
    this.rest("golden");
    this.time(after);
  }

  rest(side: Side) {
    this.untime();
    const now = performance.now();
    this.letGo(now);
    this.gaps.send(0, 0, now);
    this.rows.send(rowsFor(side), 0, now);
    this.landing = false;
    this.forget();
    this.flash = -Infinity;
    this.setSide(side);
    this.wake();
  }

  /** The pointer's here, in the viewport. */
  point(x: number, y: number) {
    if (this.showing === null || this.showing.golden === null || this.held || this.still) return;
    if (this.pointer === null) {
      this.since ??= { x, y };
      if (Math.hypot(x - this.since.x, y - this.since.y) < PICK_UP) return;
      this.untime();
      const now = performance.now();
      const [from, to] = this.across(now);
      const edge = this.side === "current" ? to : from;
      this.lag.send((this.leaving?.at(now) ?? edge) - x, 0, now);
      this.lag.send(0, CATCH_UP_MS, now);
      this.leaving = null;
      this.landing = false;
      this.gaps.send(1, GAPS_MS, now);
    }
    this.pointer = x;
    const [from, to] = this.across(performance.now());
    this.setSide(x > (from + to) / 2 ? "current" : "golden");
    this.wake();
  }

  /** The pointer's gone, so the line carries on off the nearer edge. */
  leave() {
    this.since = null;
    if (this.pointer === null) return;
    const now = performance.now();
    const [from, to] = this.across(now);
    this.leaving = new Tween(this.pointer + this.lag.at(now));
    this.leaving.send(this.side === "current" ? to : from, CATCH_UP_MS, now);
    this.pointer = null;
    this.wake();
  }

  /** The viewport's. */
  get width(): number {
    return this.canvas?.clientWidth ?? 0;
  }

  /** Holds all of the image showing still, to be drawn on, with whatever gaps are open. */
  hold() {
    const now = performance.now();
    this.untime();
    const gaps = this.gaps.at(now);
    this.letGo(now);
    this.gaps.send(gaps, 0, now);
    this.rows.send(rowsFor(this.side), 0, now);
    this.held = true;
    this.forget();
    this.wake();
  }

  letDown() {
    if (!this.held) return;
    this.held = false;
    this.gaps.send(0, GLIDE_MS, performance.now());
    this.wake();
  }

  /** What's at a point in the viewport, or in the page column a drag began in, the nearest to it. */
  placeAt(x: number, y: number, began?: number): Place {
    const now = performance.now();
    if (this.showing === null) return { x: 0, y: 0, column: 0 };
    const { width } = this.showing.lineup;
    const [scale, laid, per] = [this.scale.at(now), this.laid(now), this.perColumn];
    const across = (x - this.left.at(now)) / scale;
    const column = began ?? clamp(Math.floor(across / (width + GUTTER)), 0, this.camera.columns - 1);
    const inColumn = clamp(across - column * (width + GUTTER), 0, width);
    const band = bandsAt(laid, inColumn);
    const row = clamp((y - this.top.at(now)) / scale, 0, per) + column * per;
    const found = band.find((each) => each.tall > 0 && row < each.top + each.tall) ?? band.findLast((each) => each.tall > 0);
    if (found === undefined) return { x: inColumn, y: row, column };
    return { x: inColumn, y: found.y + clamp((row - found.top) / found.tall, 0, 1) * linedRows(found), column };
  }

  /** Where a lined-up box is on screen, now or once nothing's moving: a piece in each page column it's in. */
  piecesAt(box: BoundingBox, when: "now" | "settled" = "now"): readonly BoundingBox[] {
    if (this.showing === null) return [];
    const now = when === "now" ? performance.now() : Infinity;
    return this.piecesOf(box, this.laid(now), this.scale.at(now), this.left.at(now), this.top.at(now));
  }

  private get timed() {
    return this.timer !== undefined;
  }

  private time(after: number) {
    this.timer = setTimeout(() => this.go("current"), after);
    this.wake();
  }

  private untime() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private forget() {
    this.passed.fill(-Infinity);
    this.moved = -Infinity;
  }

  private letGo(now: number) {
    if (this.pointer !== null || this.leaving !== null) this.gaps.send(0, GLIDE_MS, now);
    this.pointer = null;
    this.leaving = null;
    this.since = null;
    this.crossed = null;
  }

  private get glides() {
    return this.showing !== null && (this.showing.lineup.shifted || this.showing.lineup.moves.length > 0);
  }

  private setSide(side: Side) {
    if (this.side === side) return;
    this.side = side;
    for (const hear of this.sides) hear();
  }

  private dropLight() {
    clearTimeout(this.asking);
    this.asked = null;
    this.light?.exact.close();
    this.light?.glow.close();
    this.light = null;
  }

  /** Until it comes, the last one is drawn at the new size, if there was one. */
  private askForLight(after: number) {
    const ask = this.showing?.light ?? null;
    clearTimeout(this.asking);
    this.asked = null;
    if (ask === null) return;
    const asked = (this.asked = Symbol());
    this.asking = setTimeout(() => {
      const { scale, columns } = this.camera;
      ask({ ratio: scale * window.devicePixelRatio, halo: HALO, columns }).then(
        (light) => {
          if (this.asked !== asked) {
            light.exact.close();
            light.glow.close();
            return;
          }
          this.dropLight();
          this.light = { ...light, columns };
          this.wake();
        },
        // Both images still show, with nothing lit, and the page says why.
        () => {
          if (this.asked === asked) this.asked = null;
          this.wake();
        },
      );
    }, after);
  }

  private wake() {
    if (this.raf !== 0 || this.canvas === null) return;
    this.canvas.setAttribute("data-pending", "");
    this.raf = requestAnimationFrame(this.draw);
  }

  /** The image's own edges in the viewport, as much of it as is on screen. */
  private across(now: number): readonly [from: number, to: number] {
    const { width } = this.showing!.lineup;
    const { columns } = this.camera;
    const left = this.left.at(now);
    return [Math.max(0, left), Math.min(this.canvas?.clientWidth ?? Infinity, left + (columns * (width + GUTTER) - GUTTER) * this.scale.at(now))];
  }

  /** Rows a page column holds. */
  private get perColumn() {
    return Math.ceil(this.showing!.lineup.height / this.camera.columns);
  }

  private laid(now: number): Laid[] {
    const [rows, gaps] = [this.rows.at(now), this.gaps.at(now)];
    const bottoms = new Map<number, number>();
    return this.showing!.lineup.bands.map((band) => {
      const top = bottoms.get(band.x) ?? 0;
      const own = band.goldenRows + (band.currentRows - band.goldenRows) * rows;
      const tall = own + (linedRows(band) - own) * gaps;
      bottoms.set(band.x, top + tall);
      return { ...band, top, tall };
    });
  }

  /** A lined-up box where it is at this moment: a piece in each page column it's in. */
  private piecesOf({ x, y, width, height }: BoundingBox, laid: readonly Laid[], scale: number, left: number, top: number): BoundingBox[] {
    const middle = x + width / 2;
    const inBand = bandsAt(laid, middle);
    const rowAt = (row: number) => {
      const found = inBand.find((each) => row < each.y + linedRows(each)) ?? inBand.at(-1);
      if (found === undefined) return row;
      return found.top + (row - found.y) * (found.tall / Math.max(1, linedRows(found)));
    };
    const [from, to] = [rowAt(y), rowAt(y + height)];
    const per = this.perColumn;
    const pieces: BoundingBox[] = [];
    for (let column = Math.min(this.camera.columns - 1, Math.floor(from / per)); column * per <= to && column < this.camera.columns; column++) {
      const [low, high] = [Math.max(from, column * per), Math.min(to, (column + 1) * per)];
      if (column * per === to && to > from) break;
      pieces.push({ x: left + (column * (this.showing!.lineup.width + GUTTER) + x) * scale, y: top + (low - column * per) * scale, width: width * scale, height: Math.max(0, high - low) * scale });
    }
    return pieces;
  }

  private readonly draw = () => {
    this.raf = 0;
    const { canvas, showing } = this;
    if (canvas === null) return;
    if (showing === null) return canvas.removeAttribute("data-pending");
    const { lineup, current } = showing;
    const golden = showing.golden ?? current;
    const now = performance.now();
    const ratio = window.devicePixelRatio;
    const [wide, high] = [canvas.clientWidth, canvas.clientHeight];
    if (canvas.width !== Math.round(wide * ratio) || canvas.height !== Math.round(high * ratio)) {
      canvas.width = Math.round(wide * ratio);
      canvas.height = Math.round(high * ratio);
    }
    const context = canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);

    if (this.leaving !== null && !this.leaving.busy(now)) {
      this.rows.send(rowsFor(this.side), 0, now);
      this.leaving = null;
      this.crossed = null;
      this.gaps.send(0, GLIDE_MS, now);
    }
    const [scale, left, top] = [this.scale.at(now), this.left.at(now), this.top.at(now)];
    const line = this.pointer !== null ? this.pointer + this.lag.at(now) : (this.leaving?.at(now) ?? null);
    const laid = this.laid(now);
    const { width } = lineup;
    const { columns } = this.camera;
    const per = this.perColumn;
    const tall = Math.max(...laid.map((each) => each.top + each.tall));
    smoothFor(context, scale * ratio);

    // To whole device pixels, so pieces that meet have no crack between them.
    const X = (column: number, x: number) => Math.round((left + (column * (width + GUTTER) + x) * scale) * ratio);
    const Y = (column: number, y: number) => Math.round((top + (y - column * per) * scale) * ratio);

    const inColumns = (low: number, until: number, paint: (column: number) => void) => {
      for (let column = Math.max(0, Math.floor(low / per)); column < columns && column * per < until; column++) paint(column);
    };
    const clipTo = (column: number, onto = context) => {
      onto.beginPath();
      onto.rect(X(column, 0), Y(column, column * per), X(column, width) - X(column, 0), Y(column, Math.min(tall, (column + 1) * per)) - Y(column, column * per));
      onto.clip();
    };
    const paint = (side: Side, lined: boolean) => {
      for (let column = 0; column < columns; column++) {
        context.save();
        clipTo(column);
        const put = (image: HTMLImageElement, band: Band, from: number, rows: number, y: number, h: number) => putRows(context, image, band, from, rows, (x) => X(column, x), y, h, ratio);
        for (const each of laid) {
          if (each.tall <= 0 || each.top >= (column + 1) * per || each.top + each.tall <= column * per) continue;
          const [y, h] = [Y(column, each.top), Y(column, each.top + each.tall) - Y(column, each.top)];
          if (rowsOn(each, side) === 0 && lined) {
            hatch(context, X(column, each.x), y, X(column, each.x + each.width) - X(column, each.x), h, ratio);
            continue;
          }
          // Shutting, it's the other image that has what's going.
          const from = rowsOn(each, side) > 0 ? side : otherSide(side);
          const rows = Math.min(rowsOn(each, from), each.tall);
          put(from === "golden" ? golden : current, each, topOn(each, from), rows, y, each.goldenRows === each.currentRows ? h : Math.round(rows * scale * ratio));
        }
        // A band with fewer gaps ends sooner, so its last row carries on down.
        for (const band of lastBands(laid)) {
          const bottom = band.top + band.tall;
          if (bottom >= tall - 0.5 || tall <= column * per || bottom >= (column + 1) * per) continue;
          const image = side === "golden" ? golden : current;
          put(image, band, image.naturalHeight - 1, 1, Y(column, bottom), Y(column, tall) - Y(column, bottom));
        }
        context.restore();
      }
    };

    if (line === null) {
      paint(this.side, this.held);
      this.fly(context, laid, now, (x, y) => {
        const column = clamp(Math.floor(y / per), 0, columns - 1);
        return [X(column, x), Y(column, y)];
      }, scale * ratio);
    } else {
      const at = Math.round(line * ratio);
      for (const side of ["current", "golden"] as const) {
        context.save();
        context.beginPath();
        if (side === "current") context.rect(0, 0, at, canvas.height);
        else context.rect(at, 0, canvas.width - at, canvas.height);
        context.clip();
        paint(side, true);
        context.restore();
      }
    }

    context.strokeStyle = "#8888";
    context.lineWidth = 1;
    inColumns(0, tall, (column) => context.strokeRect(X(column, 0) - 0.5, Y(column, column * per) - 0.5, X(column, width) - X(column, 0) + 1, Y(column, Math.min(tall, (column + 1) * per)) - Y(column, column * per) + 1));

    // Once rows have landed, so the light is on where things are and not on where they were.
    const gliding = (lineup.shifted && this.rows.busy(now)) || (line === null && this.gaps.busy(now));
    if (this.landing && !gliding && (this.light !== null || this.asked === null)) {
      this.landing = false;
      if (this.light !== null) this.flash = now;
    }
    const { light } = this;
    const lit = light === null ? 0 : 0.9 * (1 - clamp((now - this.flash) / FLASH_MS, 0, 1));
    const shine = (onto: CanvasRenderingContext2D, bitmap: ImageBitmap) => {
      const from = bitmap.width / lineup.width;
      const down = bitmap.height / lineup.height;
      for (const each of laid) {
        const rows = linedRows(each);
        if (rows === 0) continue;
        // Something that's gone still gets a line where it was.
        const shown = Math.max(each.tall, 3 / scale);
        inColumns(each.top, each.top + shown, (column) => {
          onto.save();
          if (each.tall > 0) clipTo(column, onto);
          onto.drawImage(bitmap, each.x * from, each.y * down, each.width * from, rows * down, X(column, each.x), Y(column, each.top), X(column, each.x + each.width) - X(column, each.x), Y(column, each.top + shown) - Y(column, each.top));
          onto.restore();
        });
      }
    };
    if (lit > 0) {
      // Smoothed whatever the size, since the glow is small, and blurred by being drawn large.
      const smooth = context.imageSmoothingEnabled;
      context.imageSmoothingEnabled = true;
      context.globalAlpha = lit;
      shine(context, light!.glow);
      context.imageSmoothingEnabled = smooth;
      context.globalAlpha = 0.8 * lit;
      shine(context, light!.exact);
      context.globalAlpha = lit;
      for (const { at, color } of lineup.changes) {
        if (Math.max(at.width, at.height) * scale >= SPOT) continue;
        for (const piece of this.piecesOf(at, laid, scale, left, top)) this.spot(context, piece, ratio, color);
      }
      context.globalAlpha = 1;
    }

    if (line !== null) {
      const [from, to] = this.across(now);
      if (line > from && line < to) {
        const [y0, y1] = [Math.max(0, top), Math.min(high, top + Math.min(per, tall) * scale)];
        // As easy to see on white as on black.
        context.fillStyle = "#767676";
        context.fillRect(Math.round((line - 1.5) * ratio), y0 * ratio, 3 * ratio, (y1 - y0) * ratio);
      }
      this.pass(this.crossed ?? line, line, wide, now);
      this.crossed = line;
    }
    // Over the line, so the line itself is lit where it's on something that differs.
    const ghost = now - this.moved < GHOST_MS;
    if (light !== null && (line !== null || ghost)) this.haunt(context, line, (onto) => shine(onto, light.exact), wide, ratio, now);
    this.drawn = now;

    if (light !== null && light.columns === columns) {
      // Just off the image, or at the edge of the window once the image runs past it.
      const strip = (x: number, y: number, w: number, h: number) => context.fillRect(Math.round(x * ratio), Math.round(y * ratio), Math.round(w * ratio), Math.round(h * ratio));
      const beside = (edge: number) => Math.max(0, edge - OFF - STRIP);
      const above = beside(top);
      const leftOf = (column: number) => left + column * (width + GUTTER) * scale;
      context.fillStyle = "#8884";
      inColumns(0, tall, (column) => {
        strip(leftOf(column), above, width * scale, STRIP);
        strip(beside(leftOf(column)), top, STRIP, (Math.min(tall, (column + 1) * per) - column * per) * scale);
      });
      context.fillStyle = this.stripColor;
      inColumns(0, tall, (column) => {
        for (const [from, to] of light.edges.columns[column] ?? []) strip(leftOf(column) + from * scale, above, Math.max(2, (to - from) * scale), STRIP);
      });
      // Rows go where the widest band puts them, since that's what shifts.
      const band = laid.reduce((most, each) => (each.width > most.width ? each : most));
      const widest = laid.filter(({ x }) => x === band.x);
      for (const [from, to] of light.edges.rows) {
        for (const piece of this.piecesOf({ x: band.x, y: from, width: band.width, height: to - from }, widest, scale, left, top)) strip(beside(piece.x - band.x * scale), piece.y, STRIP, Math.max(2, piece.height));
      }
    }

    const moving = [this.scale, this.left, this.top, this.rows, this.gaps, this.lag].some((each) => each.busy(now)) || this.leaving !== null || ghost || lit > 0;
    if (moving) this.wake();
    const placing = [this.showing, this.camera, wide, high, scale, left, top, this.rows.at(now), this.gaps.at(now)];
    if (placing.some((each, index) => each !== this.placing[index])) {
      this.placing = placing;
      this.frame++;
      for (const hear of this.frames) hear();
    }
    // For whoever waits for it to be done, as its stories do.
    canvas.toggleAttribute("data-pending", moving || this.asked !== null || this.timed);
  };

  /** What moved goes where it's going, over what was there before it. */
  private fly(context: CanvasRenderingContext2D, laid: readonly Laid[], now: number, place: (x: number, y: number) => readonly [number, number], scale: number) {
    const t = this.rows.at(now);
    const { lineup, current, golden } = this.showing!;
    if (!this.rows.busy(now) || golden === null || lineup.moves.length > MOST_FLOWN) return;
    const [landing, leaving] = this.side === "current" ? [current, golden] : [golden, current];
    for (const flight of lineup.moves) {
      // Where a block is now, and the row the other image has there.
      const shown = (box: BoundingBox, side: Side) => {
        const band = bandHolding(laid, side, box);
        return band === undefined ? { y: box.y, other: box.y } : { y: band.top + box.y - topOn(band, side), other: box.y - topOn(band, side) + topOn(band, otherSide(side)) };
      };
      const [was, is] = [shown(flight.golden, "golden"), shown(flight.current, "current")];
      const [target, spot] = this.side === "current" ? [flight.current, is] : [flight.golden, was];
      const [w, h] = [target.width * scale, target.height * scale];
      context.drawImage(leaving, target.x, spot.other, target.width, target.height, ...place(target.x, spot.y), w, h);
      const at = place(flight.golden.x + (flight.current.x - flight.golden.x) * t, was.y + (is.y - was.y) * t);
      context.save();
      context.shadowColor = (lineup.changes.find(({ at }) => at.x <= target.x && target.x < at.x + at.width && at.y <= spot.y && spot.y < at.y + at.height) ?? lineup.changes[0])?.color ?? "#0000";
      context.shadowBlur = 16 * window.devicePixelRatio;
      context.drawImage(landing, target.x, target.y, target.width, target.height, ...at, w, h);
      context.restore();
    }
  }

  /** Marks everywhere the line's been since the last frame, and when, so a fast sweep fades as evenly as a slow one. */
  private pass(from: number, to: number, wide: number, now: number) {
    if (this.passed.length !== wide) this.passed = new Float64Array(wide).fill(-Infinity);
    if (from === to) return;
    this.moved = now;
    const began = Math.max(this.drawn, now - 50);
    for (let x = Math.max(0, Math.floor(Math.min(from, to))); x <= Math.min(wide - 1, Math.max(from, to)); x++) {
      this.passed[x] = began + (now - began) * clamp((x - from) / (to - from), 0, 1);
    }
  }

  /** The mask, as bright at each column as the line was there lately. */
  private haunt(context: CanvasRenderingContext2D, line: number | null, shine: (onto: CanvasRenderingContext2D) => void, wide: number, ratio: number, now: number) {
    const { layer, fade } = this;
    const { width, height } = context.canvas;
    if (layer.width !== width || layer.height !== height) {
      layer.width = width;
      layer.height = height;
    }
    if (fade.width !== wide) {
      fade.width = wide;
      fade.height = 1;
    }
    const alphas = new ImageData(wide, 1);
    let [low, until] = [wide, 0];
    for (let x = 0; x < wide; x++) {
      const age = (now - (this.passed[x] ?? -Infinity)) / GHOST_MS;
      const ghost = age >= 1 || calm() ? 0 : 0.8 * (1 - age) ** 1.6;
      const near = line === null ? 0 : Math.abs(x + 0.5 - line) <= 1.5 ? 1 : 0;
      const alpha = Math.max(ghost, near);
      if (alpha <= 0.004) continue;
      alphas.data[x * 4 + 3] = alpha * 255;
      low = Math.min(low, x);
      until = x + 1;
    }
    if (until <= low) return;
    fade.getContext("2d")!.putImageData(alphas, 0, 0);
    const onto = layer.getContext("2d")!;
    const [x, across] = [low * ratio, (until - low) * ratio];
    onto.save();
    onto.imageSmoothingEnabled = context.imageSmoothingEnabled;
    onto.beginPath();
    onto.rect(x, 0, across, height);
    onto.clip();
    onto.clearRect(x, 0, across, height);
    shine(onto);
    onto.globalCompositeOperation = "destination-in";
    onto.drawImage(fade, low, 0, until - low, 1, x, 0, across, height);
    onto.restore();
    context.drawImage(layer, x, 0, across, height, x, 0, across, height);
  }

  private spot(context: CanvasRenderingContext2D, { x, y, width, height }: BoundingBox, ratio: number, color: string) {
    const [middle, center] = [(x + width / 2) * ratio, (y + height / 2) * ratio];
    const light = context.createRadialGradient(middle, center, 0, middle, center, SPOT * ratio);
    light.addColorStop(0, color);
    light.addColorStop(0.35, color);
    light.addColorStop(1, `${color}00`);
    context.fillStyle = light;
    context.fillRect(middle - SPOT * ratio, center - SPOT * ratio, 2 * SPOT * ratio, 2 * SPOT * ratio);
  }
}
