export default function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded-lg border border-error/20 bg-error-bg p-3 text-sm text-error">
      <p className="font-medium">Something went wrong</p>
      <p className="mt-1 break-words">{message}</p>
      <p className="mt-1">Is the Django server running (python manage.py runserver)?</p>
    </div>
  );
}
