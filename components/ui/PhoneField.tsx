"use client";

import type { FormEvent } from "react";
import { Field } from "@/components/ui/Field";
import { phoneInput } from "@/server/format/phone";

/**
 * A phone number field that takes digits only. No maxLength: a pasted
 * "(216) 555-0101" must arrive whole before the punctuation is stripped.
 */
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
      defaultValue={phoneInput(defaultValue ?? "")}
      onInput={onInput}
    />
  );
}
