import { mount } from '@ajustor/speedster'
import { createContainer, createRouter } from '@ajustor/speedster/router'
import { application } from './app/module.ts'
import { chargerSession } from './lib/session.ts'
import { routes } from './routes.generated.ts'

const container = createContainer(application)
void chargerSession()

mount(createRouter({ routes, container }), {
  target: document.getElementById('app')!,
})
