import {authorizeApiRequest} from '@/lib/studio-auth-request';
const ACUITY_APPOINTMENTS_URL = 'https://acuityscheduling.com/api/v1/appointments'

export async function GET() {
  const denied=await authorizeApiRequest(undefined,false);if(denied)return denied;

  const userId = process.env.ACUITY_USER_ID
  const apiKey = process.env.ACUITY_API_KEY

  if (!userId || !apiKey) {
    return Response.json(
      {
        success: false,
        status: 500,
        message: 'Acuity integration is not configured.',
      },
      { status: 500 },
    )
  }

  const authHeader = `Basic ${Buffer.from(`${userId}:${apiKey}`).toString('base64')}`
  const url = new URL(ACUITY_APPOINTMENTS_URL)
  url.searchParams.set('max', '1')

  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
      },
      cache: 'no-store',
    })

    let payload: unknown = null

    try {
      payload = await response.json()
    } catch {
      payload = null
    }

    if (!response.ok) {
      return Response.json(
        {
          success: false,
          status: response.status,
          message: 'Acuity request failed.',
        },
        { status: response.status },
      )
    }

    const appointments = Array.isArray(payload) ? payload : []

    return Response.json({
      success: true,
      status: response.status,
      message: 'Acuity credentials are valid.',
      sampleCount: appointments.length,
    })
  } catch {
    return Response.json(
      {
        success: false,
        status: 502,
        message: 'Unable to reach Acuity API.',
      },
      { status: 502 },
    )
  }
}
