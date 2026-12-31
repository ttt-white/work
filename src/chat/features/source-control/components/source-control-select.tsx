import { SelectField } from '@/chat/ui/select';

export function SourceControlSelect({
  value,
  label,
  options,
  onChange,
}: {
  value: string;
  label: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
}) {
  return <SelectField label={label} value={value} options={options} change={onChange} className="px-2 text-xs" />;
}
