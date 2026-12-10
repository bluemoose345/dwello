"use client";

import type { FormEvent } from "react";
import { Field } from "@/components/ui/Field";
import { PHONE_DIGITS, phoneInput } from "@/server/format/phone";

/** A phone number field that takes digits only. */
export function PhoneField({ id, name, label = "Phone", defaultValue, autoComplete = "tel" }: { id: string; name: string; label?: string; defaultValue?: string; autoComplete?: string }) {
  function onInput(event: FormEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const cleaned = phoneInput(input.value);
    if (cleaned !== input.value) input.value = cleaned;
  }
  return (
    <Field
      id={id}
      name={name}
      label={label}
      type="tel"
      inputMode="numeric"
      autoComplete={autoComplete}
      maxLength={PHONE_DIGITS}
      defaultValue={phoneInput(defaultValue ?? "")}
      onInput={onInput}
    />
  );
}
