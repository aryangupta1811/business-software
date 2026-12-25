import type { DocumentRequestView } from '@business-software/shared';
import { useCallback, useRef, useState } from 'react';
import { apiFile, apiRequest, ApiError } from '../api/client';

/** Where one paper's PDF is, for the button and the line under it. */
export type PdfPhase = 'idle' | 'making' | 'done' | 'slow' | 'failed' | 'tooMany' | 'offline';

/** The worker takes a second or two; a third try after two failures is still inside this. */
const WAIT_MS = 30_000;
const LOOK_EVERY_MS = 1_000;

/** Asks for the PDF at `path` and waits until it is made, then hands it to the downloads. */
async function fetchPdf(path: string, body?: unknown): Promise<PdfPhase> {
  try {
    const { id } = await apiRequest<DocumentRequestView>('POST', path, body);
    const deadline = Date.now() + WAIT_MS;
    while (!(await apiFile(`${path}/${id}`))) {
      if (Date.now() >= deadline) return 'slow';
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
    }
    return 'done';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === 'network') return 'offline';
    return error.code === 'too_many_documents' ? 'tooMany' : 'failed';
  }
}

/**
 * Download PDF (P1.15 PR 2, design section 5; `02` #30). Each paper, by its address, has its own
 * phase, so the counter can print, share or start the next bill while one is being made.
 */
export function usePdf() {
  const [phases, setPhases] = useState<Readonly<Record<string, PdfPhase>>>({});
  const making = useRef(new Set<string>());

  const download = useCallback(async (path: string, body?: unknown) => {
    if (making.current.has(path)) return;
    const say = (phase: PdfPhase) => {
      setPhases((now) => ({ ...now, [path]: phase }));
    };
    making.current.add(path);
    say('making');
    try {
      say(await fetchPdf(path, body));
    } finally {
      making.current.delete(path);
    }
  }, []);

  /** Back to the button alone, when the paper asked for changes (another period). */
  const forget = useCallback((path: string) => {
    if (!making.current.has(path)) setPhases((now) => ({ ...now, [path]: 'idle' }));
  }, []);

  return { phase: (path: string): PdfPhase => phases[path] ?? 'idle', download, forget };
}

export type Pdf = ReturnType<typeof usePdf>;
