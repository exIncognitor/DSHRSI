import { compileLayout, type SkillExperience } from './column-skill.ts'

/** Show the evidence behind a physical column index, including its expanded ancestors. */
export function trainingExamples(experience: SkillExperience) {
  return (experience.checkedLayouts ?? []).map(check => {
    const paths = compileLayout(check.input).paths(true)
    return {request:experience.request, ...check, expectedHeader:paths[check.expected],
      observedHeader:check.observed === null ? null : paths[check.observed]}
  })
}
