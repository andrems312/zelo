import { queryOptions, useMutation } from '@tanstack/react-query';
import type { CreateRoomsInput, Room, RoomInput } from '@zelo/shared';
import { api } from '@/lib/api';
import { useInvalidateProof } from '@/features/records/queries';

export const roomsQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['rooms', { propertyId }],
    queryFn: () => api<{ rooms: Room[] }>('GET', `/properties/${propertyId}/rooms`).then((r) => r.rooms),
  });

export function useSaveRoom(propertyId: string, id?: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: RoomInput) =>
      (id
        ? api<{ room: Room }>('PATCH', `/rooms/${id}`, input)
        : api<{ room: Room }>('POST', `/properties/${propertyId}/rooms`, input)
      ).then((r) => r.room),
    onSuccess: invalidate,
  });
}

export function useCreateRooms(propertyId: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (input: CreateRoomsInput) =>
      api<{ rooms: Room[] }>('POST', `/properties/${propertyId}/rooms/batch`, input).then((r) => r.rooms),
    onSuccess: invalidate,
  });
}

export function useReorderRooms(propertyId: string) {
  const invalidate = useInvalidateProof();
  return useMutation({
    mutationFn: (ids: string[]) =>
      api<{ rooms: Room[] }>('POST', `/properties/${propertyId}/rooms/order`, { ids }).then((r) => r.rooms),
    onSuccess: invalidate,
  });
}

export function useDeleteRoom() {
  const invalidate = useInvalidateProof();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/rooms/${id}`), onSuccess: invalidate });
}
