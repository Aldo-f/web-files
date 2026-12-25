import { expect, openFiles, test, testFile } from './fixtures'

test('shows French units, counts and key names', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'x'.repeat(1536)), testFile('b.txt', 'text'))
  await page.getByRole('combobox').selectOption('fr')
  await expect(page.getByRole('row', { name: /a\.txt/ })).toContainText('1,5 Ko')
  await page.getByRole('checkbox', { name: 'Sélectionner a.txt' }).check()
  await expect(page.getByRole('button', { name: 'Supprimer', exact: true })).toHaveAttribute('title', 'Suppr')
  await page.getByRole('checkbox', { name: 'Sélectionner a.txt' }).uncheck()
  await page.getByRole('searchbox').fill('zz')
  await page.getByRole('checkbox', { name: 'Également dans les sous-dossiers' }).check()
  await expect(page.getByText('0 résultat', { exact: true })).toBeVisible()
})
