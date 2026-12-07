const months = ['ENE.', 'FEB.', 'MAR.', 'ABR.', 'MAY.', 'JUN.', 'JUL.', 'AGO.', 'SEP.', 'OCT.', 'NOV.', 'DIC.'];

export function publicationDateParts(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return { dayMonth: `${day} ${months[Number(month) - 1]}`, year };
}
