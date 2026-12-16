import { describe, expect, it } from 'vitest';
import { updateEquipmentInput, updatePropertyInput, updateRecordInput, updateTaskInput } from './index';

describe('schemas de edição', () => {
  it('não aplicam valores padrão a campos não enviados', () => {
    expect(updatePropertyInput.parse({ name: 'Casa da praia' })).toEqual({ name: 'Casa da praia' });
    expect(updateTaskInput.parse({ title: 'Trocar refil' })).toEqual({ title: 'Trocar refil' });
    expect(updateEquipmentInput.parse({ name: 'Bomba' })).toEqual({ name: 'Bomba' });
    expect(updateRecordInput.parse({ kind: 'repair' })).toEqual({ kind: 'repair' });
    expect(updateRecordInput.parse({ category: 'gas' })).toEqual({ category: 'gas' });
  });
});
