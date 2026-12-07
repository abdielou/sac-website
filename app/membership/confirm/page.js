import LayoutWrapper from '@/components/LayoutWrapper'
import { noindexMetadata } from '@/lib/seo'
import ConfirmContent from './ConfirmContent'

// The token travels in the URL fragment, so the server never sees it. This
// page is still private to the holder of the link: keep it out of the index.
export const metadata = noindexMetadata({
  title: 'Confirmar formulario de membresía',
  description: 'Confirma el formulario de membresía de la Sociedad de Astronomía del Caribe.',
  path: '/membership/confirm',
})

export default function ConfirmPage() {
  return (
    <LayoutWrapper>
      <ConfirmContent />
    </LayoutWrapper>
  )
}
