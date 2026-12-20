// Bayan — toolbar popup entry point ("Practice now" + settings link).
(function () {
  'use strict';

  const footer = document.createElement('div');
  footer.className = 'bayan-popup';
  const practice = document.createElement('button');
  practice.type = 'button';
  practice.textContent = 'Practice Quran recitation';
  practice.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ target: 'bayan-sw', type: 'bayan:practice-now' });
    window.close();
  });
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'link';
  settings.textContent = 'Settings';
  settings.addEventListener('click', () => chrome.runtime.openOptionsPage());
  footer.append(practice, settings);
  document.querySelector('.container').append(footer);
})();
