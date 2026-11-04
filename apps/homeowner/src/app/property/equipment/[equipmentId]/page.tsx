'use client';

import { useParams } from 'next/navigation';

import { EquipmentItemPage } from '../../../../components/property/property-screens';

/** `/property/equipment/:id?property=`: one item with its facts and their history. */
export default function Page() {
  const params = useParams<{ equipmentId: string }>();
  return <EquipmentItemPage equipmentId={params.equipmentId} />;
}
