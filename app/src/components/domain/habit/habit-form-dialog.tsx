import { useMutation } from '@apollo/client';
import { useEffect } from 'react';
import { useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { isHexColor } from '@/components/ui/color-picker';
import { Form } from '@/components/ui/form';
import { RadioGroupField, type RadioOption } from '@/components/ui/radio-group-field';
import { placeHabit } from '@/lib/cache';
import { asPeriod, describeAmountLimit, describeCadence, isPeriod, maxAmount, maxTargetFor } from '@/lib/cadence';
import { describeError } from '@/lib/errors';
import { CreateHabitDocument, UpdateHabitDocument } from '@/lib/graphql';
import { newId } from '@/lib/new-id';
import { PALETTE } from '@/lib/palette';
import { Period, periodOf } from '@/lib/periods';
import type { HabitSummary } from './types';

const CADENCES: readonly RadioOption[] = [
  { value: Period.Day, label: 'Daily' },
  { value: Period.Week, label: 'Weekly' },
  { value: Period.Month, label: 'Monthly' },
];

type HabitValues = {
  name: string;
  notes: string;
  cue: string;
  color: string;
  period: Period;
  /** `null` while the box is empty: a number field that has been cleared holds no number. */
  targetCount: number | null;
  /** How much of the habit one kept day asks for. `null` while the box is empty, as above. */
  dailyAmount: number | null;
};

/**
 * What the form starts with: the habit's values, or a new habit's.
 *
 * @param habit - The habit being edited, or undefined for a new one.
 * @returns The form's values.
 */
const valuesOf = (habit: HabitSummary | undefined): HabitValues => ({
  name: habit?.name ?? '',
  notes: habit?.notes ?? '',
  cue: habit?.cue ?? '',
  color: habit?.color ?? PALETTE[0],
  period: habit ? asPeriod(habit.period) : Period.Day,
  targetCount: habit?.targetCount ?? 1,
  dailyAmount: habit?.dailyAmount ?? 1,
});

/** Creates a habit, or edits the one it is given. */
export function HabitFormDialog({
  open,
  onOpenChange,
  today,
  habit,
  nextPosition = 0,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The caller's day: the lists a saved habit is written into are keyed by it. */
  today: string;
  /** The habit to edit. Left out, the dialog creates one. */
  habit?: HabitSummary;
  /** Where a new habit goes in the list. Ignored when editing. */
  nextPosition?: number;
}) {
  const [createHabit, { loading: isCreating, error: createError }] = useMutation(CreateHabitDocument);
  const [updateHabit, { loading: isUpdating, error: updateError }] = useMutation(UpdateHabitDocument);

  const form = useAppForm({
    defaultValues: valuesOf(habit),
    onSubmit: ({ value }) => save(value),
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    form.reset(valuesOf(habit));
  }, [open, habit, form]);

  async function save({ name, notes, cue, color, period, targetCount, dailyAmount }: HabitValues) {
    if (isCreating || isUpdating) {
      return;
    }
    const values = {
      name: name.trim(),
      notes: notes.trim() === '' ? null : notes.trim(),
      cue: cue.trim() === '' ? null : cue.trim(),
      color,
      period,
      // The fields' validators have already refused an empty box.
      targetCount: targetCount ?? 1,
      dailyAmount: dailyAmount ?? 1,
    };

    try {
      if (habit) {
        await updateHabit({ variables: { id: habit.id, set: values, today } });
      } else {
        const id = newId();
        const range = periodOf(period, today);
        await createHabit({
          variables: { values: { id, ...values, position: nextPosition }, today },
          // Every derived field is known for a habit with no days yet. Stating
          // them lets the row appear complete rather than half-drawn.
          optimisticResponse: {
            createHabit: {
              __typename: 'Habit',
              id,
              ...values,
              position: nextPosition,
              archivedAt: null,
              current: {
                __typename: 'HabitPeriod',
                start: range.start,
                end: range.end,
                done: 0,
                skipped: 0,
                target: values.targetCount,
                effectiveTarget: values.targetCount,
                met: false,
              },
              todayEntry: [],
            },
          },
          update(cache, { data }) {
            if (data?.createHabit) {
              placeHabit(cache, today, data.createHabit);
            }
          },
        });
      }
    } catch {
      // The mutation rejects as well as setting `error`. Stay open: the alert
      // says why, and what was typed is still in the fields.
      return;
    }
    onOpenChange(false);
  }

  const error = createError ?? updateError;

  return (
    <DialogLayout
      open={open}
      onOpenChange={onOpenChange}
      title={habit ? 'Edit habit' : 'New habit'}
      description="A habit is a thing you mean to do, and how often. Nothing more."
      hasUnsavedChanges={() => form.state.isDefaultValue === false}
      // Around the header, the body and the footer, so the submit is inside the form it submits.
      wrapperSlot={(parts, { className }) => (
        <form.AppForm>
          <Form className={className}>{parts}</Form>
        </form.AppForm>
      )}
      contentClassName="gap-4"
      contentSlot={
        <>
          <form.AppField
            name="name"
            validators={{ onChange: ({ value }) => (value.trim() === '' ? 'Give the habit a name.' : undefined) }}
          >
            {(field) => <field.InputField label="Name" autoFocus placeholder="Run" />}
          </form.AppField>

          {/* Asked for with the name, and never required: a cue is a plan for
              when, and a habit without one is still a habit. */}
          <form.AppField name="cue">
            {(field) => (
              <field.InputField
                label="Cue"
                placeholder="After morning coffee"
                description="Optional. The moment that sets it off — shown on Today until the day is marked."
              />
            )}
          </form.AppField>

          <RadioGroupField
            form={form}
            name="period"
            label="Cadence"
            variant="segmented"
            options={CADENCES}
            listeners={{
              // A day cannot be kept twice, so daily has no number to pick. Forced
              // here, not at submit, so the form holds what it will send.
              onChange: ({ value }) => {
                if (isPeriod(value) === false) {
                  return;
                }
                const next = value;
                const current = form.getFieldValue('targetCount') ?? 1;
                form.setFieldValue(
                  'targetCount',
                  next === Period.Day ? 1 : Math.min(Math.max(current, 1), maxTargetFor(next)),
                );
              },
            }}
          />

          <form.Subscribe selector={(state) => state.values.period}>
            {(period) =>
              period === Period.Day ? null : (
                <form.AppField
                  name="targetCount"
                  validators={{
                    // The same bounds the server enforces, said before the request
                    // rather than after it.
                    onChange: ({ value }) => {
                      const max = maxTargetFor(period);
                      if (value == null || Number.isInteger(value) === false || value < 1) {
                        return 'Enter a whole number.';
                      }
                      return value > max ? `A ${period} has at most ${max} days to keep it on.` : undefined;
                    },
                  }}
                >
                  {(field) => (
                    <field.InputField
                      label={`Times per ${period}`}
                      type="number"
                      description={
                        field.state.value != null && field.state.meta.errors.length === 0
                          ? describeCadence(period, field.state.value, 1)
                          : undefined
                      }
                    />
                  )}
                </form.AppField>
              )
            }
          </form.Subscribe>

          {/* Asked for on every cadence: a daily habit is kept once a day, and that
              day can still hold eight glasses. */}
          <form.Subscribe
            selector={(state) => ({ period: state.values.period, targetCount: state.values.targetCount })}
          >
            {({ period, targetCount }) => (
              <form.AppField
                name="dailyAmount"
                validators={{
                  onChange: ({ value }) =>
                    value == null || Number.isInteger(value) === false || value < 1 || value > maxAmount()
                      ? describeAmountLimit()
                      : undefined,
                }}
              >
                {(field) => (
                  <field.InputField
                    label="Times per day"
                    type="number"
                    description={
                      field.state.value != null && field.state.meta.errors.length === 0
                        ? describeCadence(period, targetCount ?? 1, field.state.value)
                        : undefined
                    }
                  />
                )}
              </form.AppField>
            )}
          </form.Subscribe>

          <form.AppField name="notes">
            {(field) => <field.TextAreaField label="Notes" placeholder="Optional." />}
          </form.AppField>

          {/* cubeui's picker also takes a typed hex, so the colour can be half-typed. */}
          <form.AppField
            name="color"
            validators={{
              onChange: ({ value }) => (isHexColor(value) ? undefined : 'Pick a colour, or finish the hex.'),
            }}
          >
            {(field) => <field.ColorField label="Colour" colors={PALETTE} />}
          </form.AppField>

          {error ? <Alert variant="destructive" description={describeError(error)} /> : null}
        </>
      }
      footerActionsSlot={(close) => (
        <>
          <Button variant="outline" onPress={close} content="Cancel" />
          <form.SubmitButton isEdit={habit !== undefined} editLabel="Save" />
        </>
      )}
    />
  );
}
