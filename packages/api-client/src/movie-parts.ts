/**
 * An MP4 or MOV file without what the phone wrote beside picture and sound (G-HO-005-1): place,
 * time, device, titles, and whole tracks of such notes. Nothing is encoded again. The copy is as
 * long as the file, every kept byte stays where it was, and what is not kept becomes empty space.
 * Kept is only what is named here: the boxes a player needs, and in the media data exactly the
 * samples of the picture and sound tracks, in a format named here. The samples themselves, and the
 * settings of their format that the encoder wrote, are not looked into.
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
/** The picture and sound formats it takes; a film in another one is refused. */
// prettier-ignore
const FORMATS: Readonly<Record<string, readonly string[]>> = {
  vide: [
    'avc1', 'avc3', 'hvc1', 'hev1', 'dvh1', 'dvhe', 'av01', 'vp09', 'mp4v', 's263',
    'apch', 'apcn', 'apcs', 'apco', 'ap4h', 'ap4x',
  ],
  soun: [
    'mp4a', 'alac', 'lpcm', 'sowt', 'twos', 'in24', 'ulaw', 'alaw', 'ac-3', 'ec-3', 'Opus', 'fLaC',
    'samr', 'sawb', 'apac',
  ],
};
/** What may stand in the description of a format; with its length where that is fixed. */
// prettier-ignore
const FORMAT_BOXES: Readonly<Record<string, number>> = {
  avcC: Infinity, hvcC: Infinity, lhvC: Infinity, hvcE: Infinity, av1C: Infinity, vpcC: Infinity,
  dvcC: 24, dvvC: 24, dvwC: 24, d263: 7, damr: 9,
  esds: Infinity, wave: Infinity, chan: Infinity, chnl: Infinity, dOps: Infinity, dfLa: Infinity,
  alac: Infinity, dapa: Infinity, dac3: Infinity, dec3: Infinity, srat: 8,
  pasp: 8, clap: 32, fiel: 2, btrt: 12, mdcv: 24, clli: 4,
};
/** The same inside the `wave` of a QuickTime sound format; the last name marks its end. */
const WAVE_BOXES: Readonly<Record<string, number>> = {
  ...{ frma: 4, esds: Infinity, enda: 2, alac: Infinity, chan: Infinity },
  ...{ mp4a: 0, '\0\0\0\0': 0 },
};
const SAMPLE_GROUPS: readonly string[] = ['roll', 'prol', 'rap ', 'sync', 'tsas'];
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
  private pieces = 0;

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

  /** Empties what follows the first `length` bytes of the content. */
  private cut(box: Box, length: number): void {
    check(box.body + length <= box.end);
    this.bytes.fill(0, box.body + length, box.end);
  }

  /** The length of a box of numbers, from its own version and count. */
  private lengthOf({ name, body }: Box, late: boolean, samples: number): number | undefined {
    const rows = (length: number): number => 8 + this.view.getUint32(body + 4) * length;
    const oneSize = this.view.getUint32(body + 4) !== 0;
    const lengths: Readonly<Record<string, number>> = {
      ...{ mvhd: late ? 112 : 100, tkhd: late ? 96 : 84, mdhd: late ? 36 : 24 },
      ...{ clef: 12, prof: 12, enof: 12, vmhd: 12, smhd: 8, cslg: late ? 44 : 24 },
      ...{ elst: rows(late ? 20 : 12), stts: rows(8), ctts: rows(8), stsc: rows(12) },
      ...{ stss: rows(4), stps: rows(4), stco: rows(4), co64: rows(8) },
      ...{ stsz: oneSize ? 12 : 12 + samples * 4, sdtp: 4 + samples },
    };
    return lengths[name];
  }

  /** Of a box of numbers only the numbers stay; times and unused fields are emptied. */
  private trim(box: Box, samples: number): void {
    check(box.body + 8 <= box.end);
    if (box.name === 'sbgp' || box.name === 'sgpd') {
      this.group(box);
      return;
    }
    const late = this.view.getUint8(box.body) === 1; // the second version has longer numbers
    const length = this.lengthOf(box, late, samples);
    check(length !== undefined);
    this.cut(box, length);
    const unsaid: Readonly<Record<string, readonly Piece[]>> = late
      ? {
          mvhd: [
            [4, 20],
            [38, 48],
            [84, 108],
          ],
          tkhd: [
            [4, 20],
            [24, 28],
            [36, 44],
          ],
          mdhd: [[4, 20]],
        }
      : {
          mvhd: [
            [4, 12],
            [26, 36],
            [72, 96],
          ],
          tkhd: [
            [4, 12],
            [16, 20],
            [24, 32],
          ],
          mdhd: [[4, 12]],
        };
    for (const [from, to] of unsaid[box.name] ?? []) {
      this.bytes.fill(0, box.body + from, box.body + to);
    }
  }

  /** Groups of samples only of a known kind, and only where the length of each entry is given. */
  private group(box: Box): void {
    const size = box.end - box.body;
    const version = this.view.getUint8(box.body);
    if (size < 16) {
      this.empty(box);
      return;
    }
    const known = SAMPLE_GROUPS.includes(nameAt(this.view, box.body + 4));
    const at = (n: number): number => this.view.getUint32(box.body + n);
    // none of the known kinds needs more than four bytes for an entry
    const plain = box.name === 'sbgp' || (version === 1 && at(8) > 0 && at(8) <= 4);
    if (!known || version > 1 || !plain) this.empty(box);
    else if (box.name === 'sgpd') this.cut(box, 16 + at(12) * at(8));
    else this.cut(box, version === 1 ? 16 + at(12) * 8 : 12 + at(8) * 8);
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
      check(FORMATS[kind]?.includes(entry.name) === true);
      this.bytes.fill(0, entry.body + 12, entry.body + 16); // the maker of the encoder
      // the name of the encoder
      if (kind === 'vide') this.bytes.fill(0, entry.body + 42, entry.body + 74);
      for (const box of this.children(entry.body + fields, entry.end)) {
        if (box.name === 'colr' && box.end - box.body >= 10) {
          // of the colours only the numbers, never a profile with texts of its own
          const form = nameAt(this.view, box.body);
          if (form === 'nclc') this.cut(box, 10);
          else if (form === 'nclx') this.cut(box, 11);
          else this.empty(box);
        } else {
          this.only(box, FORMAT_BOXES);
          if (box.name !== 'wave') continue;
          for (const inner of this.children(box.body, box.end)) this.only(inner, WAVE_BOXES);
        }
      }
    }
  }

  private only(box: Box, named: Readonly<Record<string, number>>): void {
    const length = Object.hasOwn(named, box.name) ? named[box.name] : undefined;
    if (length === undefined) this.empty(box);
    else if (box.body + length < box.end) this.cut(box, length);
  }

  /** Where the samples of a track lie in the file, chunk by chunk. */
  private samples(table: readonly Box[], kind: string): Piece[] {
    const sizes = one(table, 'stsz');
    const counts = this.words(sizes, 4, 2);
    const [same, total] = [counts(0), counts(1)];
    // plain sound in QuickTime counts in another unit
    check(!(kind === 'soun' && same === 1));
    for (const box of table) if (box.name !== 'stsd') this.trim(box, total);
    if (total === 0) return [];
    const sizeOf = same === 0 ? this.words(sizes, 12, total) : undefined;

    const wide = table.some((b) => b.name === 'co64');
    const places = one(table, wide ? 'co64' : 'stco');
    const chunks = this.words(places, 4, 1)(0);
    this.pieces += chunks;
    check(this.pieces <= MOST_PIECES);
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
      if (part.name === 'tkhd') this.trim(part, 0);
      else if (part.name !== 'mdia') for (const inner of this.keep(part)) this.trim(inner, 0);
    }
    const inMedia = this.keep(media);
    this.trim(one(inMedia, 'mdhd'), 0);
    this.nameless(handler);
    const info = this.keep(one(inMedia, 'minf'));
    for (const other of info) {
      if (other.name === 'hdlr') this.nameless(other);
      else if (other.name.endsWith('mhd')) this.trim(other, 0);
    }
    this.references(one(this.keep(one(info, 'dinf')), 'dref'));
    const table = this.keep(one(info, 'stbl'));
    this.formats(one(table, 'stsd'), kind);
    const samples = this.samples(table, kind);
    if (samples.length === 0) this.empty(box); // a track with nothing in it
    return samples;
  }

  /** Cleans the index; gives the places of the samples that are kept. */
  clean(): readonly Piece[] {
    const film = boxAt(this.view, 0, 0, this.bytes.byteLength);
    const all = this.children(film.body, film.end);
    check(!all.some((b) => b.name === 'mvex' || b.name === 'cmov'));
    const kept = this.keep(film);
    this.trim(one(kept, 'mvhd'), 0);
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
