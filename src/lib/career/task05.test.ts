import { describe, expect, it } from 'vitest';

import { contrastRatio, inkOnWhite } from '@/app/api/resume/[id]/export/docx';

/**
 * Ticket 05. The reviewer measured the Word company line at 1.48:1 on white.
 * A theme accent is picked for rules and badges, where a pale grey looks fine;
 * the same value used for small text is unreadable. Every accent the templates
 * ship must end up readable once it is used as text.
 */
const SHIPPED_ACCENTS = [
  '#d4d4d8', // classic — the one the reviewer measured
  '#a8a29e', // japanese
  '#c4a747', // finance
  '#d4af37', // elegant
  '#e94560', // modern
  '#3b82f6', // mosaic
  '#222222',
  '#000000',
];

describe('readable ink (ticket 05)', () => {
  it('keeps the pale classic accent recognisable but readable', () => {
    const ink = inkOnWhite('#d4d4d8');
    expect(contrastRatio(`#${ink}`, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#d4d4d8', '#FFFFFF')).toBeLessThan(2);
  });

  it('darkens every shipped accent until small text passes on white', () => {
    for (const accent of SHIPPED_ACCENTS) {
      const ink = `#${inkOnWhite(accent)}`;
      expect(contrastRatio(ink, '#FFFFFF'), accent).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('leaves an already-dark accent alone', () => {
    expect(inkOnWhite('#222222')).toBe('222222');
  });

  it('falls back instead of throwing on a malformed colour', () => {
    expect(inkOnWhite('not-a-colour')).toBe('222222');
  });
});
