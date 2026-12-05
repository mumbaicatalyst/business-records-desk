for (const button of document.querySelectorAll('[data-copy-upi]')) {
  button.addEventListener('click', async () => {
    const value = button.dataset.copyUpi;
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNode(document.querySelector('#upi-payee'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'Select and copy the UPI ID';
    }
  });
}
