export default function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[24px] font-semibold tracking-[0.01em] text-squarage-black select-none">
      {children}
    </h3>
  );
}
