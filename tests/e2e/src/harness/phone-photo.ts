/**
 * A real small photo as a phone saves it: a JPEG of 16 by 12 points with a place, a time and a device
 * written beside the picture, and a clip after its end. The apps send the picture alone.
 */
const PICTURE = Buffer.from(
  [
    '/9j/wAARCAAMABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUF',
    'BAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdI',
    'SUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJ',
    'ytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREA',
    'AgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2',
    'Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3',
    'uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4e',
    'Hh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/9sAQwELDAwSERIfEREfSzMqM0tLS0tLS0tLS0tL',
    'S0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tL/90ABAAB/9oADAMBAAIRAxEAPwDIg072rag072rX',
    'ggj9K2oII/Suati5GGW46Wh//9k=',
  ].join(''),
  'base64',
);

/** What stands in the details of the photo, and in nothing the apps may send. */
export const PLANTED = 'PLANTED';

const part = (marker: number, body: Buffer): Buffer =>
  Buffer.concat([
    Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]),
    body,
  ]);

/** Tables that are read and written over by the picture's own: a true JPEG of exactly the size asked for. */
function filler(size: number): Buffer {
  const table = part(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])); // 69 bytes
  const tables = part(0xdb, Buffer.concat([table.subarray(4), table.subarray(4)])); // 134 bytes
  const noRestart = part(0xdd, Buffer.alloc(2)); // 6 bytes
  const made: Buffer[] = [];
  let left = size;
  const put = (piece: Buffer): void => {
    made.push(piece);
    left -= piece.length;
  };
  while (left % 3 !== 0) put(tables);
  if (left % 2 !== 0) put(table);
  while (left > 0) put(noRestart);
  if (left !== 0) throw new Error(`a photo of this size cannot be made (${String(size)} over)`);
  return Buffer.concat(made);
}

/** The details as a phone writes them: the maker in an EXIF part, and a description with the place. */
const DETAILS = Buffer.concat([
  part(
    0xe1,
    Buffer.concat([
      Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01', 'latin1'),
      // the maker: 14 characters, 26 bytes after the start of the list
      Buffer.from([0x01, 0x0f, 0, 2, 0, 0, 0, 14, 0, 0, 0, 26, 0, 0, 0, 0]),
      Buffer.from(`${PLANTED} PHONE\0`),
    ]),
  ),
  part(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${PLANTED} PLACE 41.2 N, 2030-01-05`)),
]);

/** `size`: of the picture alone, as it is sent; the file the phone gives is larger. */
export function phonePhoto(
  name = 'after.jpg',
  size = 4096,
): { readonly name: string; readonly mimeType: string; readonly buffer: Buffer } {
  const buffer = Buffer.concat([
    PICTURE.subarray(0, 2),
    DETAILS,
    filler(size - PICTURE.length),
    PICTURE.subarray(2),
    Buffer.from(`${PLANTED} CLIP`),
  ]);
  return { name, mimeType: 'image/jpeg', buffer };
}
