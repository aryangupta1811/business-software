import { MAX_QUESTION_LENGTH } from '@business-software/shared';
import { ArrowUp } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';

/** From here on the box counts the letters. */
const NEARLY_FULL = MAX_QUESTION_LENGTH - 100;

/**
 * Where the question is typed. While an answer is coming the next question can be typed but not
 * sent, and the focus never leaves the box.
 */
export function QuestionBox({
  box,
  working,
  onAsk,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  working: boolean;
  onAsk: (question: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState('');
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, [box]);

  const send = () => {
    const question = draft.trim();
    if (working || question === '') return;
    onAsk(question);
    setDraft('');
    box.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // A Hindi input method uses Enter to choose a word.
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label htmlFor={id} className="sr-only">
        {t('assistant.box.label')}
      </label>
      <div className="flex items-end gap-2 rounded-lg border border-input-border bg-surface p-1.5 shadow-card has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-accent">
        <textarea
          ref={box}
          id={id}
          rows={1}
          value={draft}
          maxLength={MAX_QUESTION_LENGTH}
          placeholder={t('assistant.box.placeholder')}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={onKeyDown}
          className="field-sizing-content max-h-40 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2 text-body outline-none placeholder:text-muted"
        />
        <Button type="submit" disabled={working || draft.trim() === ''}>
          <ArrowUp aria-hidden="true" />
          {t('assistant.box.send')}
        </Button>
      </div>
      <p
        id={`${id}-hint`}
        className="mt-2 flex justify-between gap-4 px-1 text-label text-muted tabular-nums"
      >
        <span>{t(working ? 'assistant.box.wait' : 'assistant.box.hint')}</span>
        {draft.length >= NEARLY_FULL && (
          <span>
            {t('assistant.box.length', { used: draft.length, most: MAX_QUESTION_LENGTH })}
          </span>
        )}
      </p>
    </form>
  );
}
