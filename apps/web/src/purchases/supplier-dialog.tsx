import {
  DEFAULT_DUE_DAYS,
  fieldErrors,
  INDIAN_STATES,
  isStateCode,
  MAX_DUE_DAYS,
  supplierSchema,
  type FieldErrors,
  type SupplierView,
} from '@business-software/shared';
import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Dialog, DialogActions } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { useFieldError } from '../lib/field-error';
import { createSupplier, readSupplier, updateSupplier } from './api';
import { without } from './entry';

interface Form {
  name: string;
  phone: string;
  gstin: string;
  stateCode: string;
  creditDays: string;
}

const formOf = (supplier: SupplierView): Form => ({
  name: supplier.name,
  phone: supplier.phone ?? '',
  gstin: supplier.gstin ?? '',
  stateCode: supplier.stateCode,
  creditDays: String(supplier.creditDays),
});

/** The state a GSTIN names in its first two digits, or null while it names none. */
const gstinState = (gstin: string): string | null => {
  const code = gstin.trim().slice(0, 2);
  return isStateCode(code) ? code : null;
};

/**
 * Adds a supplier, or edits one (`04` #1). With a GSTIN the state is the one it names, so it
 * fills itself in and can't be picked; without one the person picks it.
 */
export function SupplierDialog({
  open,
  supplier,
  name = '',
  stateCode,
  onSaved,
  onClose,
}: {
  open: boolean;
  /** The supplier being edited; null adds one. */
  supplier: SupplierView | null;
  /** What was typed in the supplier box, for a new one. */
  name?: string;
  /** The shop's own state: where most of its suppliers are. Null until it is read. */
  stateCode: string | null;
  onSaved: (saved: SupplierView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      wide
      title={t(supplier === null ? 'suppliers.form.addTitle' : 'suppliers.form.editTitle')}
      onClose={onClose}
    >
      <SupplierForm
        supplier={supplier}
        start={
          supplier === null
            ? {
                name,
                phone: '',
                gstin: '',
                stateCode: stateCode ?? '',
                creditDays: String(DEFAULT_DUE_DAYS),
              }
            : formOf(supplier)
        }
        onSaved={onSaved}
        onClose={onClose}
      />
    </Dialog>
  );
}

function SupplierForm({
  supplier,
  start,
  onSaved,
  onClose,
}: {
  supplier: SupplierView | null;
  start: Form;
  onSaved: (saved: SupplierView) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const errorText = useFieldError();
  const [form, setForm] = useState(start);
  const [version, setVersion] = useState(supplier?.version ?? 1);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failed, setFailed] = useState<'stale' | 'archived' | 'network' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const states = INDIAN_STATES.map(({ code }) => ({ code, name: t(`states.${code}`) })).sort(
    (a, b) => a.name.localeCompare(b.name, i18n.language),
  );
  const fromGstin = gstinState(form.gstin);

  const set = (field: keyof Form, value: string) => {
    const state = field === 'gstin' ? gstinState(value) : null;
    setForm({ ...form, [field]: value, ...(state !== null && { stateCode: state }) });
    setErrors(without(without(errors, field), state === null ? field : 'stateCode'));
  };

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const days = form.creditDays.trim();
    const parsed = supplierSchema.safeParse({
      ...form,
      creditDays: /^\d+$/.test(days) ? Number(days) : days,
    });
    const found: FieldErrors = parsed.success ? {} : fieldErrors(parsed.error);
    if (form.stateCode === '') found.stateCode = 'choose';
    setErrors(found);
    setFailed(null);
    if (!parsed.success) {
      focusFirst(element, found);
      return;
    }
    setBusy(true);
    try {
      onSaved(
        supplier === null
          ? await createSupplier(parsed.data)
          : await updateSupplier(supplier.id, { ...parsed.data, version }),
      );
    } catch (error) {
      if (!(error instanceof ApiError)) setFailed('failed');
      else if (Object.keys(error.fields).length > 0) {
        setErrors(error.fields);
        focusFirst(element, error.fields);
      } else if (error.code === 'gstin_taken') {
        setErrors({ gstin: error.code });
        focusFirst(element, { gstin: error.code });
      } else if (error.code === 'stale' && supplier !== null) {
        // Someone else's change must not be overwritten unseen: show it, then ask again.
        const latest = await readSupplier(supplier.id).catch(() => null);
        if (latest === null) setFailed('failed');
        else {
          setForm(formOf(latest));
          setVersion(latest.version);
          setFailed('stale');
        }
      } else {
        setFailed(error.code === 'network' || error.code === 'archived' ? error.code : 'failed');
      }
    } finally {
      setBusy(false);
    }
  }

  const message = (field: keyof Form) => {
    const code = errors[field];
    if (code === 'gstin_taken') return t('suppliers.form.gstinTaken');
    if (code === 'gstin_state') return t('suppliers.form.gstinState');
    if (field === 'creditDays' && code !== undefined)
      return t('suppliers.form.creditDaysInvalid', { max: MAX_DUE_DAYS });
    return errorText(field, code);
  };
  const text = (field: keyof Form) => ({
    name: field,
    value: form[field],
    onChange: (event: { target: { value: string } }) => {
      set(field, event.target.value);
    },
  });

  return (
    <form noValidate onSubmit={(event) => void submit(event)}>
      <div className="grid grid-cols-2 gap-x-5 gap-y-4">
        <div className="col-span-2">
          <Field label={t('suppliers.form.name')} error={message('name')}>
            {(props) => <Input {...props} autoComplete="off" {...text('name')} />}
          </Field>
        </div>
        <Field
          label={t('suppliers.form.gstin')}
          hint={t('suppliers.form.gstinHint')}
          error={message('gstin')}
        >
          {(props) => (
            <Input
              {...props}
              autoComplete="off"
              spellCheck={false}
              maxLength={15}
              className="tabular-nums uppercase"
              {...text('gstin')}
            />
          )}
        </Field>
        <Field
          label={t('suppliers.form.state')}
          hint={fromGstin === null ? undefined : t('suppliers.form.stateFromGstin')}
          error={message('stateCode')}
        >
          {(props) => (
            <Select {...props} disabled={fromGstin !== null} {...text('stateCode')}>
              <option value="">{t('suppliers.form.chooseState')}</option>
              {states.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('suppliers.form.phone')} error={message('phone')}>
          {(props) => (
            <Input
              {...props}
              type="tel"
              autoComplete="off"
              className="tabular-nums"
              {...text('phone')}
            />
          )}
        </Field>
        <Field
          label={t('suppliers.form.creditDays')}
          hint={t('suppliers.form.creditDaysHint')}
          error={message('creditDays')}
        >
          {(props) => (
            <Input
              {...props}
              inputMode="numeric"
              autoComplete="off"
              className="tabular-nums"
              {...text('creditDays')}
            />
          )}
        </Field>
      </div>
      {failed !== null && (
        <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-4 py-3 text-danger">
          {t(`suppliers.form.problems.${failed}`)}
        </p>
      )}
      <DialogActions
        onClose={onClose}
        confirm={t(supplier === null ? 'suppliers.form.add' : 'suppliers.form.save')}
        busy={busy}
      />
    </form>
  );
}

/** Puts the cursor in the first field an error is about. */
function focusFirst(form: HTMLFormElement, errors: FieldErrors): void {
  const first = [...form.elements].find(
    (element) => (element.getAttribute('name') ?? '') in errors && element.hasAttribute('name'),
  );
  if (first instanceof HTMLElement) first.focus();
}
