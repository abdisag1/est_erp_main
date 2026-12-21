export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: 'linear-gradient(160deg, #134E4A 0%, #0b2f2c 100%)' }}>
      {children}
    </div>
  )
}
