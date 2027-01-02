/**
 * An MP4 or MOV file without what the phone wrote beside picture and sound (G-HO-005-1): place,
 * time, device, titles, and whole tracks of such notes. Nothing is encoded again. The copy is as
 * long as the file, every kept byte stays where it was, and what is not kept becomes empty space.
 * Kept is only what is named here: the boxes a player needs, and in the media data exactly the
 * samples of the picture and sound tracks. The samples themselves are not looked into.
 *
 * The media data is never read into memory: the copy refers to parts of the file. Anything that does
 * not add up, and a file in fragments, gives `undefined`.
 */
type Bytes = Uint8Array<ArrayBuffer>;
type Piece = readonly [from: number, to: number];

interface Box {
  readonly at: number;
  /** Where the content starts. */
  readonly body: number;
  readonly end: number;
  readonly name: string;
}

/** Thrown inside this module only: the file is not one this code can vouch for. */
class Unclear extends Error {}

function check(fine: boolean): asserts fine {
  if (!fine) throw new Unclear();
}

const MOVIE_BOXES: Readonly<Record<string, readonly string[]>> = {
  moov: ['mvhd', 'trak'],
  trak: ['tkhd', 'tapt', 'edts', 'mdia'],
  tapt: ['clef', 'prof', 'enof'],
  edts: ['elst'],
  mdia: ['mdhd', 'hdlr', 'minf'],
  minf: ['vmhd', 'smhd', 'hdlr', 'dinf', 'stbl'],
  dinf: ['dref'],
  // prettier-ignore
  stbl: ['stsd', 'stts', 'ctts', 'cslg', 'stss', 'stps', 'sdtp', 'stsc', 'stsz', 'stco', 'co64', 'sgpd', 'sbgp'],
};
/** What may stand in the description of a picture or sound format. */
// prettier-ignore
const FORMAT_BOXES: readonly string[] = [
  'avcC', 'hvcC', 'lhvC', 'hvcE', 'dvcC', 'dvvC', 'dvwC', 'av1C', 'vpcC', 'd263',
  'esds', 'wave', 'chan', 'chnl', 'srat', 'dOps', 'dac3', 'dec3', 'dac4', 'dfLa', 'alac', 'dapa',
  'pasp', 'clap', 'fiel', 'btrt', 'mdcv', 'clli',
];
/** The index of an hour of video is a few megabytes. */
const LARGEST_INDEX = 64 * 1024 * 1024;
const MOST_PIECES = 200_000;
const EMPTY: Bytes = new Uint8Array(64 * 1024);
const FREE = [0x66, 0x72, 0x65, 0x65] as const;

const nameAt = (view: DataView, at: number): string =>
  String.fromCharCode(...[0, 1, 2, 3].map((n) => view.getUint8(at + n)));

/** The box at `at` of the file, whose first bytes are at `offset` of `view`; it ends by `limit`. */
function boxAt(view: DataView, offset: number, at: number, limit: number): Box {
  check(offset + 8 <= view.byteLength);
  let size = view.getUint32(offset);
  let head = 8;
  if (size === 1) {
    check(offset + 16 <= view.byteLength);
    size = Number(view.getBigUint64(offset + 8));
    head = 16;
  } else if (size === 0) {
    size = limit - at; // to the end
  }
  check(size >= head && at + size <= limit);
  return { at, body: at + head, end: at + size, name: nameAt(view, offset + 4) };
}

const viewOf = (bytes: Bytes): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function one(boxes: readonly Box[], name: string): Box {
  const [box, second] = boxes.filter((b) => b.name === name);
  check(box !== undefined && second === undefined);
  return box;
}

/** The index of the film (`moov`), changed in place. */
class Index {
  private readonly view: DataView;
  constructor(private readonly bytes: Bytes) {
    this.view = viewOf(bytes);
  }

  private children(from: number, to: number): readonly Box[] {
    const found: Box[] = [];
    let at = from;
    // QuickTime may end a list with a zero
    while (to - at >= 8 && this.view.getUint32(at) !== 0) {
      const box = boxAt(this.view, at, at, to);
      found.push(box);
      at = box.end;
    }
    this.bytes.fill(0, at, to);
    return found;
  }

  private empty(box: Box): void {
    this.bytes.set(FREE, box.at + 4);
    this.bytes.fill(0, box.body, box.end);
  }

  /** Reads `count` numbers of a table, from `from` on. */
  private words(box: Box, from: number, count: number): (n: number) => number {
    check(box.body + from + count * 4 <= box.end);
    return (n) => this.view.getUint32(box.body + from + n * 4);
  }

  /** Keeps the named boxes of `parent` and empties the others; gives the kept ones. */
  private keep(parent: Box): readonly Box[] {
    const named = MOVIE_BOXES[parent.name] ?? [];
    return this.children(parent.body, parent.end).filter((box) => {
      if (named.includes(box.name)) return true;
      this.empty(box);
      return false;
    });
  }

  /** The two times of a header go: 4 bytes each, or 8 in its second version. */
  private timeless(box: Box): void {
    check(box.body + 20 <= box.end);
    const length = this.view.getUint8(box.body) === 1 ? 16 : 8;
    this.bytes.fill(0, box.body + 4, box.body + 4 + length);
  }

  /** The name and the maker of a handler go; its kind stays. */
  private nameless(handler: Box): void {
    this.bytes.fill(0, handler.body + 12, handler.end);
  }

  /** Every sample lies in this very file; a place elsewhere is never followed. */
  private references(dref: Box): void {
    for (const entry of this.children(dref.body + 8, dref.end)) {
      check(entry.end - entry.body >= 4 && (this.view.getUint32(entry.body) & 1) === 1);
      this.bytes.fill(0, entry.body + 4, entry.end);
    }
  }

  private formats(stsd: Box, kind: string): void {
    for (const entry of this.children(stsd.body + 8, stsd.end)) {
      let fields: number | undefined = 78;
      check(entry.body + 28 <= entry.end);
      if (kind === 'soun') fields = [28, 44, 64][this.view.getUint16(entry.body + 8)];
      check(fields !== undefined && entry.body + fields <= entry.end);
      // the name of the encoder
      if (kind === 'vide') this.bytes.fill(0, entry.body + 42, entry.body + 74);
      for (const box of this.children(entry.body + fields, entry.end)) {
        // of the colours only the numbers, never a profile with texts of its own
        const colours = box.name === 'colr' && box.end - box.body >= 4;
        const known = colours
          ? /^ncl[cx]$/.test(nameAt(this.view, box.body))
          : FORMAT_BOXES.includes(box.name);
        if (!known) this.empty(box);
      }
    }
  }

  /** Where the samples of a track lie in the file, chunk by chunk. */
  private samples(table: readonly Box[], kind: string): Piece[] {
    const sizes = one(table, 'stsz');
    const counts = this.words(sizes, 4, 2);
    const [same, total] = [counts(0), counts(1)];
    // plain sound in QuickTime counts in another unit
    check(total > 0 && !(kind === 'soun' && same === 1));
    const sizeOf = same === 0 ? this.words(sizes, 12, total) : undefined;

    const wide = table.some((b) => b.name === 'co64');
    const places = one(table, wide ? 'co64' : 'stco');
    const chunks = this.words(places, 4, 1)(0);
    check(chunks <= MOST_PIECES);
    const place = this.words(places, 8, wide ? chunks * 2 : chunks);
    const placeOf = (n: number): number =>
      wide ? place(n * 2) * 0x1_0000_0000 + place(n * 2 + 1) : place(n);

    const runs = one(table, 'stsc');
    const count = this.words(runs, 4, 1)(0);
    const run = this.words(runs, 8, count * 3);
    check(count > 0 && run(0) === 1);
    const found: Piece[] = [];
    let sample = 0;
    for (let n = 0; n < count; n += 1) {
      const next = n + 1 < count ? run(n * 3 + 3) : chunks + 1;
      check(next > run(n * 3) && next <= chunks + 1);
      for (let chunk = run(n * 3); chunk < next; chunk += 1) {
        const from = placeOf(chunk - 1);
        const last = sample + run(n * 3 + 1);
        check(last <= total);
        let to = from;
        if (sizeOf === undefined) to += (last - sample) * same;
        else for (let each = sample; each < last; each += 1) to += sizeOf(each);
        sample = last;
        found.push([from, to]);
      }
    }
    check(sample === total);
    return found;
  }

  private track(box: Box): readonly Piece[] {
    const media = one(this.children(box.body, box.end), 'mdia');
    const handler = one(this.children(media.body, media.end), 'hdlr');
    check(handler.end - handler.body >= 12);
    const kind = nameAt(this.view, handler.body + 8);
    if (kind !== 'vide' && kind !== 'soun') {
      // notes, time codes, chapters: the whole track goes, and its samples with it
      this.empty(box);
      return [];
    }
    for (const part of this.keep(box)) {
      if (part.name === 'tkhd') this.timeless(part);
      else if (part !== media) this.keep(part);
    }
    const inMedia = this.keep(media);
    this.timeless(one(inMedia, 'mdhd'));
    this.nameless(handler);
    const info = this.keep(one(inMedia, 'minf'));
    for (const other of info.filter((b) => b.name === 'hdlr')) this.nameless(other);
    this.references(one(this.keep(one(info, 'dinf')), 'dref'));
    const table = this.keep(one(info, 'stbl'));
    this.formats(one(table, 'stsd'), kind);
    return this.samples(table, kind);
  }

  /** Cleans the index; gives the places of the samples that are kept. */
  clean(): readonly Piece[] {
    const film = boxAt(this.view, 0, 0, this.bytes.byteLength);
    const all = this.children(film.body, film.end);
    check(!all.some((b) => b.name === 'mvex' || b.name === 'cmov'));
    const kept = this.keep(film);
    this.timeless(one(kept, 'mvhd'));
    const samples = kept.filter((b) => b.name === 'trak').flatMap((box) => this.track(box));
    check(samples.length > 0);
    return samples;
  }
}

/** Sorted, and one piece where they touch. */
function joined(pieces: readonly Piece[]): readonly Piece[] {
  const found: [number, number][] = [];
  for (const [from, to] of [...pieces].sort((a, b) => a[0] - b[0])) {
    const last = found.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else if (to > from) found.push([from, to]);
  }
  return found;
}

function* space(length: number): Generator<Bytes> {
  for (let left = length; left > 0; left -= EMPTY.byteLength) {
    yield left >= EMPTY.byteLength ? EMPTY : EMPTY.subarray(0, left);
  }
}

const read = async (file: Blob, from: number, to: number): Promise<Bytes> =>
  new Uint8Array(await file.slice(from, to).arrayBuffer());

async function topLevel(file: Blob): Promise<readonly Box[]> {
  const boxes: Box[] = [];
  for (let at = 0; at < file.size; at = boxes.at(-1)?.end ?? file.size) {
    check(boxes.length < 1000);
    const head = await read(file, at, Math.min(at + 16, file.size));
    boxes.push(boxAt(viewOf(head), 0, at, file.size));
  }
  return boxes;
}

async function partsOf(file: Blob): Promise<readonly BlobPart[]> {
  const boxes = await topLevel(file);
  const film = one(boxes, 'moov');
  check(one(boxes, 'ftyp') === boxes[0] && !boxes.some((b) => b.name === 'moof'));
  check(film.end - film.at <= LARGEST_INDEX);
  const index = await read(file, film.at, film.end);
  const samples = joined(new Index(index).clean());

  const made: BlobPart[] = [];
  let next = 0;
  for (const box of boxes) {
    if (box === film) made.push(index);
    else if (box === boxes[0]) made.push(file.slice(box.at, box.end));
    else if (box.name === 'mdat') {
      made.push(file.slice(box.at, box.body));
      let at = box.body;
      for (; next < samples.length; next += 1) {
        const [from, to] = samples[next] ?? [0, 0];
        if (from >= box.end) break;
        // a sample lies in the media data, never in another part of the file
        check(from >= at && to <= box.end);
        made.push(...space(from - at), file.slice(from, to));
        at = to;
      }
      made.push(...space(box.end - at));
    } else {
      const head = await read(file, box.at, box.body);
      head.set(FREE, 4);
      made.push(head, ...space(box.end - box.body));
    }
  }
  check(next === samples.length);
  return made;
}

/** In order, together the copy; `undefined` when this file cannot be made clean without doubt. */
export async function movieParts(file: Blob): Promise<readonly BlobPart[] | undefined> {
  try {
    return await partsOf(file);
  } catch (error) {
    if (error instanceof Unclear || error instanceof RangeError) return undefined;
    throw error;
  }
}
