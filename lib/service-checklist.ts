import { z } from "zod";
import { AppError, parse } from "./validation";

export function checklistTitles(template: string) {
  const titles = template.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (titles.length > 20 || titles.some((title) => title.length > 160)) {
    throw new AppError("Use up to 20 checklist steps of at most 160 characters each.");
  }
  if (new Set(titles.map((title) => title.toLowerCase())).size !== titles.length) {
    throw new AppError("Use a different title for each checklist step.");
  }
  return titles;
}

export function checkedSteps(input: unknown, stepCount: number) {
  const steps = [...new Set(parse(z.array(z.string()).max(20), input))];
  const valid = new Set(Array.from({length: stepCount}, (_, index) => String(index)));
  if (steps.some((step) => !valid.has(step))) {
    throw new AppError("Use the checklist steps saved on this job.");
  }
  return steps;
}
