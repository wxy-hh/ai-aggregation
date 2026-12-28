import type { QimenAnalyzeRequest, QimenFormData } from './qimen-types';

export function toLocalDateTimeInputValue(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function createDefaultQimenFormData(): QimenFormData {
  return {
    datetime: toLocalDateTimeInputValue(new Date()),
    location: { name: '', lat: null, lon: null },
    category: 'decision',
    description: '',
    juMethod: 'chaibu',
    outputLength: 'detailed',
  };
}

export function mapFormToQimenRequest(formData: QimenFormData): QimenAnalyzeRequest {
  return {
    context: {
      datetime: formData.datetime,
      location: formData.location.name,
      longitude: formData.location.lon as number,
      timezone: formData.location.timezone ?? undefined,
      isStandardTime: formData.isStandardTime,
      juMethod: formData.juMethod,
    },
    question: {
      category: formData.category,
      description: formData.description.trim(),
      outputLength: formData.outputLength,
    },
  };
}
