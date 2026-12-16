const form = document.querySelector('#client-login');
const message = form.querySelector('[role="alert"]');
const submit = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  message.hidden = true;
  submit.disabled = true;
  try {
    const response = await fetch('./api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Не удалось войти. Попробуйте ещё раз.');
    }
    location.replace('/client/');
  } catch (error) {
    message.textContent = error instanceof TypeError ? 'Связь с кабинетом прервалась. Попробуйте ещё раз.' : error.message;
    message.hidden = false;
    submit.disabled = false;
  }
});
