# 7PLUS file format, as FBB-NG reads and writes it

This describes the 7PLUS v2.2 text format (by Axel Bauda, DG1BBQ) in words, so that a compatible
codec can be written from the format alone. 7PLUS turns any binary file into lines of printable
8-bit characters that survive store-and-forward mail, split into numbered parts, with error
reports (`.err`) and correction files (`.cor`) to repair lost lines. FBB-NG must produce
**byte-identical** files to the original 7PLUS program and read its files.

Everything is handled as bytes; in TypeScript a "latin1" string, one character per byte. Lines in
files FBB-NG writes are joined with a single LF, and the text ends with an LF. When reading, a line
ends at CR LF, CR or LF.

## 1. The 216-character code table

Code value `0` … `215` maps to one byte, in this order:

1. bytes `0x21` to `0x29` (values 0–8)
2. bytes `0x2B` to `0x7E` (values 9–92)
3. bytes `0x80` to `0x90` (values 93–109)
4. byte `0x92` (value 110)
5. bytes `0x94` to `0xFC` (values 111–215)

So `*` (0x2A), space, `0x91`, `0x93`, `0xFD`–`0xFF` and control characters are never data
characters. A "radix-216 digit" below means one character from this table.

## 2. The CRC

7PLUS uses one 16-bit CRC engine everywhere:

- A 256-entry table: entry *n* is the CRC-CCITT remainder of the single byte *n* (polynomial
  0x1021, most significant bit first, starting from zero, no reflection, no final XOR). This is the
  usual "XMODEM" table (entry 1 = 0x1021, entry 128 = 0x9188).
- Feeding one byte *b* into a running 16-bit value *crc*: take the table entry for the high byte of
  *crc*, and XOR it with a 16-bit value made of the *low* byte of *crc* in the high half and *b* in
  the low half. The result (16 bits) is the new *crc*. Note: the byte goes in at the bottom and the
  table is looked up with the *old* high byte; this is not the textbook XMODEM update.
- A running CRC always starts at 0.

## 3. Data lines (69 characters)

Each data line carries 62 bytes of the file. A part's data lines are numbered from 0 within that
part (the "line number", at most 511). The *absolute* line number of line *n* in part *p* is
`(p − 1) × blockLines + n`; absolute line *a* carries file bytes `a×62` … `a×62+61`. Past the end of
the file the bytes count as 0.

**Characters 1–64: the 62 bytes.** Split the 62 bytes into two halves of 31 bytes. Treat each half
as one 248-bit big-endian number and cut it into eight 31-bit pieces, most significant first. Write
each piece as four radix-216 digits, **least significant digit first** (piece mod 216, then
(piece ÷ 216) mod 216, then (piece ÷ 216²) mod 216, then piece ÷ 216³). First half's eight pieces,
then the second half's: 2 × 8 × 4 = 64 characters.

**Characters 65–67: line number and line CRC.** Run the CRC over the 64 data characters (as bytes).
Make a 23-bit value: line number × 16384 + (CRC AND 0x3FFF). Write it as three radix-216 digits,
least significant first.

**Characters 68–69: the second CRC.** Run the CRC over characters 67, 66, 65, … down to 1 (that is,
the first 67 characters in *reverse* order). Keep the low 15 bits (AND 0x7FFF) and write them as two
radix-216 digits, least significant first.

**Reading a data line:** it needs at least 67 characters, all of the first 67 from the code table.
Rebuild the 23-bit value from characters 65–67; its low 14 bits must equal the CRC of characters
1–64 (low 14 bits), otherwise the line is damaged. The line number is the 23-bit value ÷ 16384.
Characters 68–69 are not checked when reading. Decoding the 64 characters is the reverse of the
encoding above and gives 62 bytes.

## 4. Lines with a "marker CRC"

The header, the file-name line and the end line each contain the 3-byte marker `B0 B1 B2`
followed by one more byte *X*, then one check character, then the two-character second CRC:

- **Check character:** run the CRC over everything from the start of the line up to and including
  *X* (the marker and *X* included). Take the result mod 216 and write it as one radix-216 digit.
- **Second CRC:** as for data lines (section 3), over the first 67 characters of the line in
  reverse order. These lines are always exactly 62 characters before the marker, so the check
  character is character 67 and the line is 69 characters long.

A marker line "checks out" when it contains `B0 B1`, is long enough, and the character right after
*X* is the radix-216 digit of that CRC. (Only `B0 B1` is searched for; the marker starts there.)

## 5. A part

A part is: the header line, in part 1 only the file-name line, the data lines, the end line.

**Header line**, 62 characters before the marker (fields separated by single spaces):

` go_7+. ` (with the leading and trailing space) · part number, 3 decimal digits · `of` · number of
parts, 3 decimal digits · the 8.3 name (section 7) in upper case, padded with spaces to 12 · the
file length, 7 decimal digits · the number of data lines in *this* part × 64, as 4 upper-case hex
digits · blockLines as 3 upper-case hex digits · `(7PLUS v2.2)` followed by one space. Then the
marker with *X* = `*` (meaning "a long file name line follows in part 1"), the check character, the
second CRC.

Example of the first 62 characters:
` go_7+. 001 of 003 NAME.EXT     0012345 1F40 07D (7PLUS v2.2) `

**File-name line** (part 1 only): `/` + the full file name (path removed, at most 60 characters) +
as many `/` as needed, cut to exactly 62 characters; marker with *X* = `*`; check character;
second CRC.

**End line**: ` stop_7+. (` + part name + `) [` + timestamp + `]`, padded with spaces or cut to
exactly 62 characters; marker with *X* = byte `0xDB`; check character; second CRC. The part name is
the upper-case 8.3 base name + `.P` + part number as 2 upper-case hex digits + `/` + number of parts
as 2 upper-case hex digits (for example `NAME.P01/03`), or base name + `.7PL` when there is one
part. The timestamp is the file's time (Unix seconds) in upper-case hex without leading zeros.

**Splitting:** total lines = file length ÷ 62, rounded up. blockLines = the requested lines per
part, or the total if none was asked for; never more than 512. Parts = total ÷ blockLines rounded
up; more than 255 parts is an error ("use more lines per part"). An empty file is an error.

**Names of the part files** (as FBB-NG labels them): lower-case base name + `.p` + 2 lower-case hex
digits, or `.7pl` for a single part.

## 6. Reading a part

Find the line beginning ` go_7+. `; it must check out (section 4). Its fields (split on runs of
spaces after the first 8 characters): part, `of`, parts, name, length, size-hex, blockLines-hex,
and at least three more. Part, parts, length and blockLines must be non-zero and there must be at
least 10 fields. The header name, in lower case, is the default full name. In part 1, if the tenth
field's fourth character is `*` and the next line checks out, the full name is the text between
the first `/` and the next `/` (1 to 60 characters), and that line is skipped. Then every line up
to the one starting with ` stop_7+.`: empty lines are ignored; a damaged line, or one whose line
number is ≥ blockLines, is counted as damaged; otherwise its 62 bytes are kept under its line
number (the first good copy wins). If the end line checks out, the hex number between `[` and `]`
is the timestamp.

## 7. 8.3 names

From a file name: remove any path (up to the last `/` or `\`). The extension is what follows the
last dot (only if the dot is not the first character), the base is what comes before it. In both,
every character that is not a letter, digit, `-` or `_` becomes `_` (spaces, tabs, the other dots,
punctuation, accented letters: `a b.x y` → `A_B.X_Y`, `dots.in.name.tar.gz` → `DOTS_IN_.GZ`);
then cut the base to 8 characters and the extension to 3 (checked against 7PLUS 2.25 itself). An empty base
becomes `file`. The header shows `BASE.EXT` (or `BASE` with no extension) in upper case.

## 8. Error report (`.err`)

The receiver lists the absolute lines it is missing. Lines (each ending with LF):

1. ` go_text. ` + upper-case base name + `.ERR`
2. `7PLUS error report: ` + upper-case header name + ` ` + blockLines as 3 upper-case hex digits,
   then ` /full name/` only if the full name differs from the header name (ignoring case), then
   ` ` + the file length in decimal
3. For each part that has missing lines, in ascending part order: a line with the part number as 2
   upper-case hex digits; then the missing line numbers *within the part*, ascending, each as 3
   upper-case hex digits separated by single spaces, 18 to a line — a full line of 18 ends with
   one extra trailing space — and the last line of the part ends with the word `FFF` (if a part's
   numbers fill complete lines of 18, `FFF` stands alone on the next line)
4. `[` + timestamp in upper-case hex + `]`
5. `00`
6. `CRC ` + 4 upper-case hex digits: the CRC run over the lines from the one starting with `7P`
   through the `00` line, each line's bytes followed by one LF byte
7. ` stop_text.`

**Reading:** find the line starting `7PLUS error report:`; take the header name (first word),
blockLines (hex), an optional `/full name/`, and the length (decimal). If a `00` line and a
following `CRC xxxx` line are present, the CRC (computed as above from the line starting
`7PLUS error`) must match, otherwise the report is rejected. Then read the remaining text as
whitespace-separated words: a word starting `[` gives the timestamp (hex) and ends the list; a hex
word that is 0 ends the list; otherwise it is a part number, followed by hex line numbers up to the
word `FFF`.

## 9. Correction file (`.cor`)

The sender answers an error report from the original file. Lines:

1. ` go_text. ` + upper-case base name + `.COR`
2. `7PLUS correction: ` + upper-case header name + ` ` + file length in decimal + ` ` + blockLines
   as 3 upper-case hex digits, then ` [` + timestamp hex + `]` if a timestamp was given
3. For each part in the error report, in the order the report gave them: ` P` + part as 2
   upper-case hex digits + `:`; then for each requested line that lies inside the file:
   ` L` + line number within the part as 3 upper-case hex digits + `:`, and on the next line that
   line encoded exactly as in section 3 (with its within-part line number)
4. ` P00:`
5. `CRC ` + 4 upper-case hex digits over the lines from the one starting `7P` through ` P00:`,
   each followed by one LF byte
6. ` stop_text.`

A correction file is refused if the report's length is non-zero and differs from the file's.

**Reading:** find `7PLUS correction:`, read the header name, length (decimal), blockLines (hex)
and optional `[timestamp]`. A line ` Pxx:` starts part xx (hex); ` P00:` ends the file. After an
` Lnnn:` line, the next line must be a good data line whose line number equals nnn; it is kept
under the absolute line number `(part − 1) × blockLines + nnn`.

## 10. Putting a file together

Given parts (and correction files): use part 1's header if present, otherwise the first part's.
Ignore parts whose length, blockLines or number of parts differ from it, and corrections whose
length or blockLines differ. Copy each line's 62 bytes to its absolute position (first copy wins;
parts before corrections). Part 1 supplies the full name; any part's non-zero timestamp is kept.
The result is the first *length* bytes, the list of absolute lines still missing, and the part
numbers seen.

## 11. Finding 7PLUS in a message

Walk the message lines. A ` go_7+. ` line starts a part, which runs to the next ` stop_7+.` line
(included) or until the next ` go_7+. ` line (not included). A ` go_text. ` line starts a text
block up to ` stop_text.` (included); its name is the rest of that line, trimmed, in lower case.
A text block is a correction file if it reads as one, otherwise an error report if it reads as
one, otherwise nothing. Names reported: parts as in section 5; corrections keep their block name
if it is a plain file name (letters, digits, `_`, `.`, `-`), else base + `.cor`; error reports are
base + `.err`.

## 12. The functions FBB-NG calls (module `src/sevenplus/codec.ts`)

```ts
export function mcrcOk(line: string): boolean;                       // section 4
export function readCodeLine(line: string): { lineNo: number; data: Buffer } | null;  // section 3
export function dosName(file: string): { base: string; ext: string }; // section 7 (case kept)
export interface EncodedPart { name: string; part: number; parts: number; text: string }
export function encode(data: Buffer, fileName: string, opts?: { linesPerPart?: number; timestamp?: number }): EncodedPart[];
export interface PartHeader { part: number; parts: number; hdrName: string; length: number; blockLines: number; fullName: string; timestamp: number }
export interface ParsedPart extends PartHeader { lines: Map<number, Buffer>; damaged: number }
export function parsePart(text: string): ParsedPart | null;           // hdrName in lower case
export interface ParsedCor { hdrName: string; length: number; blockLines: number; timestamp: number; lines: Map<number, Buffer> }
export function parseCor(text: string): ParsedCor | null;             // lines keyed by absolute line; hdrName lower case
export interface ErrReport { hdrName: string; fullName: string; blockLines: number; length: number; timestamp: number; missing: Map<number, number[]> }
export function parseErr(text: string): ErrReport | null;             // hdrName lower case; fullName defaults to it
export function makeErr(info: { hdrName: string; fullName: string; blockLines: number; length: number; timestamp: number }, missing: number[]): string;  // missing = absolute lines
export function makeCor(data: Buffer, err: ErrReport, timestamp?: number): string;
export interface AssembleResult { hdrName: string; fullName: string; length: number; blockLines: number; parts: number; timestamp: number; data: Buffer; missing: number[]; partsSeen: number[] }
export function assemble(parts: ParsedPart[], cors?: ParsedCor[]): AssembleResult | null;
export type Segment =
  | { kind: 'part'; name: string; text: string; header: ParsedPart }
  | { kind: 'cor'; name: string; text: string; cor: ParsedCor }
  | { kind: 'err'; name: string; text: string; err: ErrReport };
export function scanMessage(body: string): Segment[];
```

Details: `encode` uses the current time when no timestamp is given and returns the parts' texts;
the full name is the file name without its path, cut to 60 characters. Segment texts are the
lines joined with LF plus a final LF. Unchanged here: the single-character repair of damaged lines
that the original program can do is not part of FBB-NG; damaged lines are reported as missing.
