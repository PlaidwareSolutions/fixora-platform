import { redirect } from 'next/navigation';

/** `/` leads to the Operations home (Operations App Specification section 5); the gate guards it. */
export default function Page(): never {
  redirect('/ops');
}
