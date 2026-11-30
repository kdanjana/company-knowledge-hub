/** Shows `text` with the first case-insensitive match of `quote` highlighted. `className` styles the highlight. */
export default function Highlight({
  text,
  quote,
  className = "rounded-sm bg-warning-bg px-0.5 text-text",
}: {
  text: string;
  quote: string;
  className?: string;
}) {
  const index = quote ? text.toLowerCase().indexOf(quote.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className={className}>{text.slice(index, index + quote.length)}</mark>
      {text.slice(index + quote.length)}
    </>
  );
}
