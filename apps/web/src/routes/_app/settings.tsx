import { zodResolver } from '@hookform/resolvers/zod';
import {
  BUSINESS_TYPES,
  DEFERRED_FEATURES,
  ALERT_TYPES,
  BUSINESS_CAP_MICRO_USD,
  FEATURE_PRESETS,
  FEATURES,
  BRANCH_STATES,
  GST_STATUSES,
  invoiceNumber,
  settingsAlertsSchema,
  settingsAssistantSchema,
  settingsBusinessSchema,
  settingsFeaturesSchema,
  settingsInvoicesSchema,
  settingsPrintingSchema,
  settingsSecuritySchema,
  settingsStockSchema,
  settingsUdhaarSchema,
  type BusinessType,
  type Feature,
  type SettingsAlertsInput,
  type SettingsAssistantInput,
  type SettingsBusinessInput,
  type SettingsFeaturesInput,
  type SettingsInvoicesInput,
  type SettingsPrintingInput,
  type SettingsSecurityInput,
  type SettingsStockInput,
  type SettingsUdhaarInput,
  type PrintSize,
  type SettingsView,
} from '@business-software/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useLocation } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  useForm,
  useWatch,
  type FieldValues,
  type Path,
  type UseFormSetError,
} from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import { ApiError, apiRequest } from '../../api/client';
import { useBranches } from '../../api/branches';
import { useSession } from '../../api/session';
import { STATUS_KEY } from '../../assistant/api';
import { LANGUAGES } from '../../i18n';
import { printBill } from '../../printing/print-bill';
import { HolidaysCard } from '../../attendance/holidays-card';
import { BranchesCard } from '../../branches/branches-card';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { ChoiceCards } from '../../components/ui/choice-cards';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import { useFieldError } from '../../lib/field-error';
import { DevicesCard } from '../../settings/devices-card';
import { PasswordCard } from '../../settings/password-card';
import { RecoveryKeyCard } from '../../settings/recovery-key-card';

/**
 * Module 00 #8–16, #3 and #21/#29, and Module 01 #12: the owner's settings, one card per save
 * (design §8). Then the
 * login's own safety: password (#46), recovery key (#31) and remembered computers (#44).
 */
export const Route = createFileRoute('/_app/settings')({
  component: Settings,
  staticData: { titleKey: 'nav.settings', permission: 'settings.view' },
});

const SETTINGS_KEY = ['settings'];

function Settings() {
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => apiRequest<SettingsView>('GET', '/api/settings'),
    // A 401 or a 500 won't fix itself in a second; the counter gets a Try again button instead.
    retry: false,
  });

  if (settings.isPending) return <p className="text-muted">{t('settings.loading')}</p>;
  if (settings.isError) {
    if (settings.error instanceof ApiError && settings.error.status === 401) {
      return (
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle>{t('settings.loggedOut.title')}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted">{t('settings.loggedOut.body')}</CardContent>
        </Card>
      );
    }
    return (
      <div role="alert" className="flex max-w-xl flex-col items-start gap-3">
        <p>{t('settings.loadFailed')}</p>
        <Button variant="secondary" onClick={() => void settings.refetch()}>
          {t('settings.retry')}
        </Button>
      </div>
    );
  }

  const view = settings.data;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {/* Printing a new recovery key prints that card alone. */}
      <div className="flex flex-col gap-6 print:hidden">
        <BusinessCard saved={view.business} />
        <BranchesCard gstStatus={view.business.gstStatus} />
        <HolidaysCard />
        <FeaturesCard saved={view.features} businessType={view.business.businessType} />
        <SecurityCard saved={view.security} />
        <StockCard saved={view.stock} />
        <UdhaarCard saved={view.udhaar} />
        <InvoicesCard saved={view.invoices} next={view.nextInvoice} />
        <PrintingCard saved={view.printing} gstStatus={view.business.gstStatus} />
        <AlertsCard saved={view.alerts} />
        <AssistantCard saved={view.assistant} />
        <PasswordCard />
      </div>
      <RecoveryKeyCard businessName={view.business.businessName} />
      <div className="print:hidden">
        <DevicesCard />
      </div>
    </div>
  );
}

/**
 * Sends one card to its PUT, then shows what the server kept (PAN and GSTIN come back upper
 * case) and updates the page's copy, so the other cards see the new business type.
 */
function useSave<Form extends FieldValues>(
  card:
    | 'business'
    | 'features'
    | 'security'
    | 'stock'
    | 'alerts'
    | 'invoices'
    | 'udhaar'
    | 'printing'
    | 'assistant',
  setError: UseFormSetError<Form>,
  onSaved: (view: SettingsView) => void,
  /** API answers that belong to one field, by code: shown on that field, not as a failed save. */
  conflicts: Record<string, { field: Path<Form>; message: string }> = {},
) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<'idle' | 'saved' | 'failed'>('idle');
  const save = async (input: unknown) => {
    setState('idle');
    try {
      const view = await apiRequest<SettingsView>('PUT', `/api/settings/${card}`, input);
      queryClient.setQueryData(SETTINGS_KEY, view);
      onSaved(view);
      setState('saved');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_body') {
        // The form checks the same schema, so this only happens if the two ever drift.
        for (const [field, code] of Object.entries(error.fields)) {
          setError(field as Path<Form>, { message: code });
        }
      } else if (error instanceof ApiError && error.code in conflicts) {
        const { field, message } = conflicts[error.code] as { field: Path<Form>; message: string };
        setError(field, { message });
      } else {
        setState('failed');
      }
    }
  };
  return { save, state };
}

/** A card with a heading the page's landmarks can name, its fields, and its own Save. */
function SettingsCard({
  title,
  lead,
  state,
  dirty,
  submitting,
  onSubmit,
  children,
}: {
  title: string;
  lead: string;
  state: 'idle' | 'saved' | 'failed';
  dirty: boolean;
  submitting: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader className="flex flex-col gap-1 px-7 pt-6">
        <CardTitle id={titleId}>{title}</CardTitle>
        <p className="text-muted">{lead}</p>
      </CardHeader>
      <CardContent className="px-7 pb-6">
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {children}
          {state === 'failed' && (
            <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
              {t('settings.saveFailed')}
            </p>
          )}
          <div className="flex items-center gap-4 border-t border-border pt-5">
            <Button type="submit" disabled={submitting}>
              {t(submitting ? 'settings.saving' : 'settings.save')}
            </Button>
            {state === 'saved' && !dirty && (
              <p role="status" className="text-label text-success">
                {t('settings.saved')}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

type BusinessForm = z.input<typeof settingsBusinessSchema>;

/** Inputs hold text, so the blanks the API sends as null start as empty strings. */
function businessForm(business: SettingsBusinessInput): BusinessForm {
  return Object.fromEntries(
    Object.entries(business).map(([key, value]) => [key, value ?? '']),
  ) as BusinessForm;
}

function BusinessCard({ saved }: { saved: SettingsBusinessInput }) {
  const { t, i18n } = useTranslation();
  const errorText = useFieldError();
  const form = useForm<BusinessForm, unknown, SettingsBusinessInput>({
    resolver: zodResolver(settingsBusinessSchema),
    defaultValues: businessForm(saved),
  });
  const { register, formState } = form;
  const { save, state } = useSave<BusinessForm>('business', form.setError, (view) => {
    form.reset(businessForm(view.business));
  });
  const error = (field: keyof BusinessForm) => errorText(field, formState.errors[field]?.message);
  const states = BRANCH_STATES.map(({ code }) => ({ code, name: t(`states.${code}`) })).sort(
    (a, b) => a.name.localeCompare(b.name, i18n.language),
  );
  const text = (field: keyof BusinessForm, label: string, extra: object = {}) => (
    <Field label={label} error={error(field)}>
      {(props) => <Input {...props} {...extra} {...register(field)} />}
    </Field>
  );

  return (
    <SettingsCard
      title={t('settings.business.title')}
      lead={t('settings.business.lead')}
      state={state}
      dirty={formState.isDirty}
      submitting={formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <div className="grid grid-cols-2 gap-x-5 gap-y-4">
        {text('businessName', t('signup.fields.businessName'), { autoComplete: 'organization' })}
        {text('ownerName', t('settings.business.fields.ownerName'), { autoComplete: 'name' })}
        <Field label={t('signup.fields.businessType')} error={error('businessType')}>
          {(props) => (
            <Select {...props} {...register('businessType')}>
              {BUSINESS_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`businessTypes.${type}.name`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {text('phone', t('signup.fields.phone'), { type: 'tel', autoComplete: 'tel' })}
        <Field label={t('signup.fields.gstStatus')} error={error('gstStatus')}>
          {(props) => (
            <Select {...props} {...register('gstStatus')}>
              {GST_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`gstStatuses.${status}.name`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {text('pan', t('settings.business.fields.pan'), { className: 'uppercase' })}
      </div>

      <CardTitle level={3} className="border-t border-border pt-5">
        {t('settings.business.branchTitle')}
      </CardTitle>
      <div className="grid grid-cols-2 gap-x-5 gap-y-4">
        {text('branchName', t('settings.business.fields.branchName'))}
        <Field label={t('signup.fields.state')} error={error('stateCode')}>
          {(props) => (
            <Select {...props} {...register('stateCode')}>
              {states.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="col-span-2">
          <Field label={t('settings.business.fields.address')} error={error('address')}>
            {(props) => (
              <Textarea {...props} autoComplete="street-address" {...register('address')} />
            )}
          </Field>
        </div>
        {text('pinCode', t('settings.business.fields.pinCode'), {
          inputMode: 'numeric',
          autoComplete: 'postal-code',
        })}
        {text('gstin', t('settings.business.fields.gstin'), { className: 'uppercase' })}
        {text('drugLicence', t('settings.business.fields.drugLicence'))}
        {text('fssai', t('settings.business.fields.fssai'), { inputMode: 'numeric' })}
      </div>
    </SettingsCard>
  );
}

/** Ticked boxes, in the list's own order: the same switches always send the same list. */
const inListOrder = (features: readonly string[]) =>
  FEATURES.filter((feature) => features.includes(feature));

const isLater = (feature: Feature) => DEFERRED_FEATURES.includes(feature);

function FeaturesCard({
  saved,
  businessType,
}: {
  saved: SettingsFeaturesInput['features'];
  businessType: BusinessType;
}) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  // The form holds only the switches that work; the ones built later (`00` #62) are shown
  // as they are stored and go back with every save, so nothing is lost.
  const stored = saved.filter(isLater);
  const form = useForm<SettingsFeaturesInput>({
    resolver: zodResolver(settingsFeaturesSchema),
    defaultValues: { features: saved.filter((feature) => !isLater(feature)) },
  });
  const { save, state } = useSave<SettingsFeaturesInput>('features', form.setError, (view) => {
    form.reset({ features: view.features.filter((feature) => !isLater(feature)) });
  });
  const preset = FEATURE_PRESETS[businessType].filter((feature) => !isLater(feature));
  const ticked = useWatch({ control: form.control, name: 'features' });
  // Changing the type keeps the switches (a kirana that also sells stationery keeps its own);
  // the type's defaults are one click away (design §7).
  const matchesPreset =
    ticked.length === preset.length && preset.every((feature) => ticked.includes(feature));

  return (
    <SettingsCard
      title={t('settings.features.title')}
      lead={t('settings.features.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() =>
        void form.handleSubmit((input) =>
          save({ features: inListOrder([...input.features, ...stored]) }),
        )()
      }
    >
      <ChoiceCards
        type="checkbox"
        label={t('settings.features.title')}
        columns="grid-cols-3"
        error={errorText('features', form.formState.errors.features?.message)}
        choices={FEATURES.map((feature) => ({
          value: feature,
          title: t(`features.${feature}`),
          ...(isLater(feature) && {
            disabled: true,
            checked: stored.includes(feature),
            hint: t('settings.features.comingLater'),
          }),
        }))}
        inputProps={form.register('features')}
      />
      {!matchesPreset && (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            form.setValue('features', [...preset], { shouldDirty: true });
          }}
        >
          {t('settings.features.useDefaults', { type: t(`businessTypes.${businessType}.name`) })}
        </Button>
      )}
    </SettingsCard>
  );
}

function SecurityCard({ saved }: { saved: SettingsSecurityInput }) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const form = useForm<SettingsSecurityInput>({
    resolver: zodResolver(settingsSecuritySchema),
    defaultValues: saved,
  });
  const { save, state } = useSave<SettingsSecurityInput>('security', form.setError, (view) => {
    form.reset(view.security);
  });
  const minutes = (field: keyof SettingsSecurityInput, label: string, hint: string) => (
    <Field
      label={label}
      hint={hint}
      error={errorText(field, form.formState.errors[field]?.message)}
    >
      {(props) => (
        <Input
          {...props}
          type="number"
          inputMode="numeric"
          className="w-28"
          {...form.register(field, { valueAsNumber: true })}
        />
      )}
    </Field>
  );

  return (
    <SettingsCard
      title={t('settings.security.title')}
      lead={t('settings.security.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <div className="grid grid-cols-2 gap-x-5 gap-y-4">
        {minutes(
          'ownerLockMinutes',
          t('settings.security.ownerLock'),
          t('settings.security.ownerLockHint'),
        )}
        {minutes(
          'staffIdleMinutes',
          t('settings.security.staffIdle'),
          t('settings.security.staffIdleHint'),
        )}
      </div>
    </SettingsCard>
  );
}

/** Module 01 #12 (owner answer 1A): one switch for the whole business; billing uses it (P1.14). */
function StockCard({ saved }: { saved: SettingsStockInput }) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const form = useForm<SettingsStockInput>({
    resolver: zodResolver(settingsStockSchema),
    defaultValues: saved,
  });
  const { save, state } = useSave<SettingsStockInput>('stock', form.setError, (view) => {
    form.reset(view.stock);
  });

  return (
    <SettingsCard
      title={t('settings.stock.title')}
      lead={t('settings.stock.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <ChoiceCards
        label={t('settings.stock.negative')}
        error={errorText('negativeStock', form.formState.errors.negativeStock?.message)}
        choices={[
          { value: 'warn', title: t('settings.stock.warn'), hint: t('settings.stock.warnHint') },
          { value: 'block', title: t('settings.stock.block'), hint: t('settings.stock.blockHint') },
        ]}
        inputProps={form.register('negativeStock')}
      />
    </SettingsCard>
  );
}

/** Module 03 #9: past a credit limit the owner is warned, or needs their password (P1.18 design §7). */
function UdhaarCard({ saved }: { saved: SettingsUdhaarInput }) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const form = useForm<SettingsUdhaarInput>({
    resolver: zodResolver(settingsUdhaarSchema),
    defaultValues: saved,
  });
  const { save, state } = useSave<SettingsUdhaarInput>('udhaar', form.setError, (view) => {
    form.reset(view.udhaar);
  });

  return (
    <SettingsCard
      title={t('settings.udhaar.title')}
      lead={t('settings.udhaar.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <ChoiceCards
        label={t('settings.udhaar.overLimit')}
        error={errorText('overCreditLimit', form.formState.errors.overCreditLimit?.message)}
        choices={[
          { value: 'warn', title: t('settings.udhaar.warn'), hint: t('settings.udhaar.warnHint') },
          {
            value: 'block',
            title: t('settings.udhaar.block'),
            hint: t('settings.udhaar.blockHint'),
          },
        ]}
        inputProps={form.register('overCreditLimit')}
      />
    </SettingsCard>
  );
}

/** Module 07 #3: which alerts the bell shows. A type switched off still records its alerts. */
function AlertsCard({ saved }: { saved: SettingsAlertsInput }) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const form = useForm<SettingsAlertsInput>({
    resolver: zodResolver(settingsAlertsSchema),
    defaultValues: { types: [...saved.types] },
  });
  const { save, state } = useSave<SettingsAlertsInput>('alerts', form.setError, (view) => {
    form.reset({ types: [...view.alerts.types] });
  });

  return (
    <SettingsCard
      title={t('settings.alerts.title')}
      lead={t('settings.alerts.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <ChoiceCards
        type="checkbox"
        label={t('settings.alerts.appLabel')}
        error={errorText('types', form.formState.errors.types?.message)}
        choices={ALERT_TYPES.map((type) => ({
          value: type,
          title: t(`alerts.types.${type}`),
          hint: t(`alerts.typeHints.${type}`),
        }))}
        inputProps={form.register('types')}
      />
      <p className="text-label text-muted">{t('settings.alerts.whatsapp')}</p>
    </SettingsCard>
  );
}

/**
 * Module 09 #17: off until the owner turns it on, under a notice of what goes to Anthropic. The
 * assistant page links here, so the card comes into view for that link.
 */
function AssistantCard({ saved }: { saved: SettingsAssistantInput }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const form = useForm<SettingsAssistantInput>({
    resolver: zodResolver(settingsAssistantSchema),
    defaultValues: saved,
  });
  const { save, state } = useSave<SettingsAssistantInput>('assistant', form.setError, (view) => {
    form.reset(view.assistant);
    // The assistant page asks again, so it doesn't open on "it is off".
    queryClient.removeQueries({ queryKey: STATUS_KEY });
  });
  const place = useRef<HTMLDivElement>(null);
  const linked = useLocation().hash === 'assistant';
  useEffect(() => {
    if (linked) place.current?.scrollIntoView();
  }, [linked]);

  return (
    <div ref={place} id="assistant" className="scroll-mt-20">
      <SettingsCard
        title={t('settings.assistant.title')}
        lead={t('settings.assistant.lead')}
        state={state}
        dirty={form.formState.isDirty}
        submitting={form.formState.isSubmitting}
        onSubmit={() => void form.handleSubmit(save)()}
      >
        <section aria-labelledby={`${id}-notice`} className="flex flex-col gap-2">
          <CardTitle level={3} id={`${id}-notice`}>
            {t('settings.assistant.notice.title')}
          </CardTitle>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-muted">
            <li>{t('settings.assistant.notice.data')}</li>
            <li>{t('settings.assistant.notice.readOnly')}</li>
            <li>{t('settings.assistant.notice.access')}</li>
            <li>
              {t('settings.assistant.notice.cost', {
                dollars: BUSINESS_CAP_MICRO_USD / 1_000_000,
              })}
            </li>
          </ul>
        </section>
        <div className="flex items-start gap-3">
          <input
            id={`${id}-enabled`}
            type="checkbox"
            role="switch"
            aria-describedby={`${id}-hint`}
            className="mt-1 size-4 shrink-0 accent-primary"
            {...form.register('enabled')}
          />
          <div className="flex flex-col">
            <label htmlFor={`${id}-enabled`} className="font-medium">
              {t('settings.assistant.enabled')}
            </label>
            <p id={`${id}-hint`} className="text-label text-muted">
              {t('settings.assistant.enabledHint')}
            </p>
          </div>
        </div>
      </SettingsCard>
    </div>
  );
}

type InvoicesForm = z.input<typeof settingsInvoicesSchema>;

/**
 * `00` #61: what starts every invoice number. A prefix that is a branch's code is refused here
 * and by the server (archived branches count too): with two branches the code starts the number,
 * and the two would hand out the same numbers.
 */
function InvoicesCard({
  saved,
  next,
}: {
  saved: SettingsInvoicesInput;
  next: SettingsView['nextInvoice'];
}) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const branches = useBranches();
  const form = useForm<InvoicesForm, unknown, SettingsInvoicesInput>({
    resolver: zodResolver(settingsInvoicesSchema),
    defaultValues: { invoicePrefix: saved.invoicePrefix ?? '' },
  });
  const { save, state } = useSave<InvoicesForm>(
    'invoices',
    form.setError,
    (view) => {
      form.reset({ invoicePrefix: view.invoices.invoicePrefix ?? '' });
    },
    {
      prefix_is_branch_code: { field: 'invoicePrefix', message: 'branch_code' },
      label_used_this_year: { field: 'invoicePrefix', message: 'used_this_year' },
    },
  );
  const all = branches.data ?? [];
  const typed = useWatch({ control: form.control, name: 'invoicePrefix' });
  const parsed = settingsInvoicesSchema.safeParse({ invoicePrefix: typed });
  const session = useSession();
  const several = all.filter((branch) => !branch.archived).length >= 2;
  const numberFor = (label: string | null, sequence: number) =>
    invoiceNumber({ label, financialYear: next.financialYear, sequence });
  // The next bill of this computer's branch: with two branches its code starts the number.
  const branchCode = session.data?.state === 'active' ? session.data.branch.code : null;
  const label = several ? branchCode : parsed.success ? parsed.data.invoicePrefix : null;

  return (
    <SettingsCard
      title={t('settings.invoices.title')}
      lead={t('settings.invoices.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() =>
        void form.handleSubmit((input) => {
          if (all.some((branch) => branch.code === input.invoicePrefix)) {
            form.setError('invoicePrefix', { message: 'branch_code' });
            return;
          }
          return save(input);
        })()
      }
    >
      <Field
        label={t('settings.invoices.prefix')}
        hint={t('settings.invoices.hint')}
        error={errorText('invoicePrefix', form.formState.errors.invoicePrefix?.message)}
      >
        {(props) => (
          <Input
            {...props}
            autoComplete="off"
            className="w-32 uppercase"
            {...form.register('invoicePrefix')}
          />
        )}
      </Field>
      {(several || parsed.success) && (
        <p className="text-muted">
          {t('settings.invoices.example', { number: numberFor(label, next.sequence) })}
        </p>
      )}
      {several && (
        <p className="text-label text-muted">
          {t('settings.invoices.branches', {
            number: numberFor(all.find((branch) => branch.headOffice)?.code ?? null, 42),
          })}
        </p>
      )}
    </SettingsCard>
  );
}

type PrintingForm = z.input<typeof settingsPrintingSchema>;

/**
 * `02` #16, #17: the language every bill prints in (the PDF follows it, #34) and the note under
 * it, with a test print of a made-up bill that shows the unsaved choice, and the one-time
 * kiosk-printing steps for a counter computer.
 */
function PrintingCard({
  saved,
  gstStatus,
}: {
  saved: SettingsPrintingInput;
  gstStatus: SettingsBusinessInput['gstStatus'];
}) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const session = useSession().data;
  const receiptSize = session?.state === 'active' ? session.printing.receiptSize : 80;
  const [testFailed, setTestFailed] = useState(false);
  const form = useForm<PrintingForm, unknown, SettingsPrintingInput>({
    resolver: zodResolver(settingsPrintingSchema),
    defaultValues: { billLanguage: saved.billLanguage, footerNote: saved.footerNote ?? '' },
  });
  const { save, state } = useSave<PrintingForm>('printing', form.setError, (view) => {
    form.reset({
      billLanguage: view.printing.billLanguage,
      footerNote: view.printing.footerNote ?? '',
    });
  });

  /** Prints a made-up bill with what is on the card now, saved or not. */
  async function testPrint(size: PrintSize) {
    setTestFailed(false);
    try {
      const { sampleBill } = await import('@business-software/print');
      const { billLanguage, footerNote } = form.getValues();
      const note = typeof footerNote === 'string' ? footerNote.trim() : '';
      await printBill(
        {
          ...sampleBill({ scheme: gstStatus, language: billLanguage }),
          footerNote: note === '' ? null : note,
        },
        size,
        null,
      );
    } catch {
      setTestFailed(true);
    }
  }

  return (
    <SettingsCard
      title={t('settings.printing.title')}
      lead={t('settings.printing.lead')}
      state={state}
      dirty={form.formState.isDirty}
      submitting={form.formState.isSubmitting}
      onSubmit={() => void form.handleSubmit(save)()}
    >
      <Field
        label={t('settings.printing.language')}
        hint={t('settings.printing.languageHint')}
        error={errorText('billLanguage', form.formState.errors.billLanguage?.message)}
      >
        {(props) => (
          <Select {...props} className="w-56" {...form.register('billLanguage')}>
            {LANGUAGES.map(({ code, name }) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field
        label={t('settings.printing.footer')}
        hint={t('settings.printing.footerHint')}
        error={errorText('footerNote', form.formState.errors.footerNote?.message)}
      >
        {(props) => <Textarea {...props} rows={2} {...form.register('footerNote')} />}
      </Field>
      <div className="flex flex-col gap-2 border-t border-border pt-5">
        <CardTitle level={3}>{t('settings.printing.test')}</CardTitle>
        <p className="text-muted">{t('settings.printing.testHint')}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              void testPrint(receiptSize === 80 ? '80' : '58');
            }}
          >
            {t('settings.printing.testReceipt', { size: receiptSize })}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              void testPrint('a4');
            }}
          >
            {t('settings.printing.testA4')}
          </Button>
        </div>
        {testFailed && (
          <p role="alert" className="text-danger">
            {t('settings.printing.testFailed')}
          </p>
        )}
      </div>
      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer font-medium">
          {t('settings.printing.guideTitle')}
        </summary>
        <div className="mt-3 flex flex-col gap-2 text-muted">
          <p>{t('settings.printing.guideLead')}</p>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5">
            {(['step1', 'step2', 'step3', 'step4'] as const).map((step) => (
              <li key={step}>{t(`settings.printing.guide.${step}`)}</li>
            ))}
          </ol>
          <p className="text-label">{t('settings.printing.guideNote')}</p>
        </div>
      </details>
    </SettingsCard>
  );
}
