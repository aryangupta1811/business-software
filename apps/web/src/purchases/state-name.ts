import { stateByCode, type StateCode } from '@business-software/shared';
import { useTranslation } from 'react-i18next';

/** The state's name in the chosen language; a code this app doesn't know shows as it is. */
export function useStateName(): (code: string) => string {
  const { t } = useTranslation();
  return (code) => (stateByCode(code) ? t(`states.${code as StateCode}`) : code);
}
