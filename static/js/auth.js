(() => {
  const { $, api } = window.CLAMS;
  const errorBox = $('#loginError');
  const form = $('#loginForm');
  const submitBtn = $('#loginSubmit');

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.add('show');
  }

  function clearError() {
    errorBox.textContent = '';
    errorBox.classList.remove('show');
  }

  document.querySelectorAll('[data-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.toggle);
      if (!input) return;
      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      button.innerHTML = window.CLAMS.icon(isPassword ? 'eyeOff' : 'eye');
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    clearError();
    submitBtn.disabled = true;

    const data = Object.fromEntries(new FormData(form));
    try {
      await api('/api/login', 'POST', {
        username: (data.username || '').trim(),
        password: data.password || '',
      });
      location.href = '/index.html';
    } catch (error) {
      showError(error.message || 'Sign in failed.');
      submitBtn.disabled = false;
    }
  });

  fetch('/api/session')
    .then((response) => {
      if (response.ok) {
        location.href = '/index.html';
      }
    })
    .catch(() => {});
})();
