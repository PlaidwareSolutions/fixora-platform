'use client';

import { useParams } from 'next/navigation';

import { EquipmentEditPage } from '../../../../../components/property-edit/equipment-edit';

/** `/property/equipment/:id/edit?property=`: correct the model and serial number of one item. */
export default function Page() {
  const params = useParams<{ equipmentId: string }>();
  return <EquipmentEditPage equipmentId={params.equipmentId} />;
}
