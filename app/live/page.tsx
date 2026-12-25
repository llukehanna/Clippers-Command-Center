import { redirect } from 'next/navigation'

// The live view is part of Home; this keeps old links and bookmarks working.
export default function LivePage() {
  redirect('/home')
}
