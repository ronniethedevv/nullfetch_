/**
 * A screen that is not built yet.
 *
 * It says which task builds it rather than showing an empty dashboard, because an empty dashboard
 * on a demo reads as a broken product.
 */
export function Placeholder({ title, what }: { title: string; what: string }) {
  return (
    <div className="card">
      <h1>{title}</h1>
      <p>{what}</p>
    </div>
  );
}
