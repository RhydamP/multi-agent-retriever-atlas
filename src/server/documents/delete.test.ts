import { describe, expect, it } from 'vitest';
import { aliasesForDocument } from '../aliases';
import { removeDocumentReference } from '../db';
import { isStoredUpload } from './delete';

describe('document deletion helpers', () => {
  it('removes every deleted document reference without changing the others', () => {
    expect(removeDocumentReference(['one', 'deleted', 'two', 'deleted'], 'deleted')).toEqual(['one', 'two']);
  });

  it('only accepts files contained by the upload directory', () => {
    expect(isStoredUpload('/app/data/uploads/id-file.pdf', '/app/data/uploads')).toBe(true);
    expect(isStoredUpload('/app/data/other/file.pdf', '/app/data/uploads')).toBe(false);
    expect(isStoredUpload('/app/data/uploads', '/app/data/uploads')).toBe(false);
  });

  it('assigns latest aliases only when requested during a rebuild', () => {
    const oldAliases = aliasesForDocument({ fileName: 'old.pdf', fileType: '.pdf', ordinal: 1, includeLatest: false });
    const latestAliases = aliasesForDocument({ fileName: 'new.pdf', fileType: '.pdf', ordinal: 2, includeLatest: true });
    expect(oldAliases).not.toContain('latest uploaded file');
    expect(latestAliases).toContain('latest uploaded file');
    expect(latestAliases).toContain('second document');
  });
});
